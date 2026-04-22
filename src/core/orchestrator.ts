import crypto from "node:crypto";
import { RuntimeConfig } from "../config/types.js";
import { ConsoleLogger } from "../telemetry/consoleLogger.js";
import { BrowserRuntime } from "../browser/browserRuntime.js";
import { ToolRegistry } from "../tools/toolRegistry.js";
import { ModelGateway } from "../model/modelGateway.js";
import { ContextEngine, ContextPacket } from "../context/contextEngine.js";
import { SubAgentRouter } from "./subAgentRouter.js";
import { RecoveryManager } from "./recoveryManager.js";
import { ApprovalGate } from "./approvalGate.js";
import { PauseController } from "./pauseController.js";
import { AgentAction, AgentDecision, AgentHistoryItem, AgentTaskResult, PageSnapshot, PendingApproval } from "./types.js";
import { computeBoundedBackoffDelayMs } from "./backoff.js";
import { SiteMemory } from "../learning/site-memory.js";
import { SiteLearner } from "../learning/site-learner.js";
import { PreActionValidator } from "./preActionValidator.js";
import { DuplicateElementDetector } from "./duplicateElementDetector.js";
import { BehaviorPatternAnalyzer } from "./behaviorPatternAnalyzer.js";
import { DecisionValidator } from "./decisionValidator.js";
import { MetricsCollector } from "../telemetry/metricsCollector.js";
import { StallDetector } from "./stallDetector.js";

export interface OrchestratorStatus {
  running: boolean;
  paused: boolean;
  pauseReason: "manual" | "ask_user" | "recovery" | null;
  stopped: boolean;
  step: number;
  runId: string | null;
  currentTask: string | null;
  pendingApproval: PendingApproval | null;
}

export class AgentOrchestrator {
  private running = false;
  private currentTask: string | null = null;
  private currentStep = 0;
  private history: AgentHistoryItem[] = [];
  private readonly contextEngine: ContextEngine;
  private readonly subAgentRouter: SubAgentRouter;
  private readonly recoveryManager: RecoveryManager;
  private readonly preActionValidator: PreActionValidator;
  private readonly duplicateDetector: DuplicateElementDetector;
  private readonly behaviorAnalyzer: BehaviorPatternAnalyzer;
  private readonly decisionValidator: DecisionValidator;
  private readonly metricsCollector: MetricsCollector;
  private readonly stallDetector: StallDetector;
  private consecutiveFailures = 0;
  private pauseReason: "manual" | "ask_user" | "recovery" | null = null;
  private lastDecisionDigestSignature: string | null = null;
  private repeatedDecisionDigestCount = 0;
  private currentRunId: string | null = null;
  private siteMemory: SiteMemory;
  private siteLearner: SiteLearner;

  public constructor(
    private readonly config: RuntimeConfig,
    private readonly logger: ConsoleLogger,
    private readonly browserRuntime: BrowserRuntime,
    private readonly tools: ToolRegistry,
    private readonly modelGateway: ModelGateway,
    private readonly pauseController: PauseController,
    private readonly approvalGate: ApprovalGate,
    private readonly apiKey: string | undefined
  ) {
    this.contextEngine = new ContextEngine(config.context);
    this.subAgentRouter = new SubAgentRouter(config.subAgents);
    this.recoveryManager = new RecoveryManager(config.recovery);
    this.preActionValidator = new PreActionValidator();
    this.duplicateDetector = new DuplicateElementDetector();
    this.behaviorAnalyzer = new BehaviorPatternAnalyzer();
    this.decisionValidator = new DecisionValidator();
    this.metricsCollector = new MetricsCollector();
    this.stallDetector = new StallDetector({
      maxRepeatedActions: 2,      // Понижено с 3 - раньше обнаруживать повторы
      maxRepeatedPages: 2,         // Понижено с 3 - раньше обнаруживать застревание
      windowSize: 10,
      maxStagnantPages: 4,         // Понижено с 5 - раньше предупреждать
    });
    this.siteMemory = new SiteMemory();
    this.siteLearner = new SiteLearner(this.siteMemory);
  }

  public async runTask(task: string): Promise<AgentTaskResult> {
    if (this.running) {
      throw new Error("Task is already running");
    }

    this.running = true;
    this.currentTask = task;
    this.currentStep = 0;
    this.history = [];
    this.consecutiveFailures = 0;
    this.pauseReason = null;
    this.lastDecisionDigestSignature = null;
    this.repeatedDecisionDigestCount = 0;
    this.stallDetector.reset(); // Очищаем детектор зависания для новой задачи
    const runId = crypto.randomUUID();
    const runStartedAt = Date.now();
    this.currentRunId = runId;
    this.pauseController.reset();

    this.logger.status("Новая задача принята", { task, runId, maxRunMs: this.config.agent.maxRunMs });
    
    // Красивый вывод задачи
    console.log('\n' + '═'.repeat(80));
    console.log('🎯 НОВАЯ ЗАДАЧА');
    console.log('═'.repeat(80));
    console.log(`📋 ${task}`);
    console.log('═'.repeat(80) + '\n');

    try {
      // НОВОЕ: Пробуем запустить браузер, если не получается - останавливаем и пробуем снова
      try {
        await this.browserRuntime.start();
      } catch (startError) {
        this.logger.warn("Не удалось запустить браузер, пробую перезапустить...");
        await this.browserRuntime.stop();
        await this.browserRuntime.start();
      }
      
      // Устанавливаем текущую задачу для контекстного управления попапами
      this.browserRuntime.setCurrentTask(task);

      for (let step = 1; step <= this.config.agent.maxSteps; step += 1) {
        this.currentStep = step;
        const stepStartedAt = Date.now();
        let stepOutcome = "running";
        let snapshotMs = 0;
        let decisionMs = 0;
        let actionMs = 0;
        const elapsedMs = Date.now() - runStartedAt;
        if (elapsedMs > this.config.agent.maxRunMs) {
          this.logger.warn("Превышен максимальный runtime задачи", {
            runId,
            elapsedMs,
            maxRunMs: this.config.agent.maxRunMs
          });
          stepOutcome = "max_run_timeout";
          this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
          this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
          return this.finalizeTaskResult(
            {
              status: "failed",
              summary: `Превышен максимальный runtime (${this.config.agent.maxRunMs}ms).`,
              stepsExecuted: step - 1
            },
            runId,
            runStartedAt
          );
        }

        if (this.pauseController.isStopped()) {
          this.logger.warn("Выполнение остановлено пользователем", { step });
          stepOutcome = "stopped";
          this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
          this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
          return this.finalizeTaskResult(
            {
              status: "stopped",
              summary: "Задача остановлена пользователем.",
              stepsExecuted: step - 1
            },
            runId,
            runStartedAt
          );
        }

        await this.pauseController.waitIfPaused();
        if (this.pauseController.isStopped()) {
          this.logger.warn("Выполнение остановлено пользователем", { step });
          stepOutcome = "stopped_after_pause";
          this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
          this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
          return this.finalizeTaskResult(
            {
              status: "stopped",
              summary: "Задача остановлена пользователем.",
              stepsExecuted: step - 1
            },
            runId,
            runStartedAt
          );
        }

        const snapshotStartedAt = Date.now();
        let snapshot;
        try {
          snapshot = await this.browserRuntime.getSnapshot();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes("context was destroyed") || message.includes("navigation")) {
            this.logger.warn(
              `STEP ${step}: контекст страницы изменился, пробую снять snapshot снова через ${this.config.agent.snapshotRetryDelayMs}мс...`
            );
            await this.sleep(this.config.agent.snapshotRetryDelayMs);
            snapshot = await this.browserRuntime.getSnapshot();
          } else {
            throw error;
          }
        }
        snapshotMs = Date.now() - snapshotStartedAt;

        const observationMonitor = {
          url: snapshot.url,
          title: snapshot.title,
          elementCount: snapshot.elements.length,
          topElements: this.buildElementMonitorPreview(snapshot)
        };
        const observationDebug: Record<string, unknown> = {
          url: snapshot.url,
          title: snapshot.title,
          elements: snapshot.elements
        };
        if (this.config.logging.showObservationDetails) {
          observationDebug.textExcerpt = snapshot.textExcerpt;
        }
        this.logger.observation(`STEP ${step}: наблюдение страницы`, observationMonitor, observationDebug);

        const contextPacket = this.contextEngine.build(task, snapshot, this.history);
        
        // ОТКЛЮЧЕНО: Vision API пока не работает с локальным прокси
        // const hasPopup = snapshot.elements.some(el => el.region === "main");
        // const hadRecentFailure = this.consecutiveFailures > 0;
        
        // if (hasPopup || (hadRecentFailure && step % 3 === 0)) {
        //   try {
        //     console.log(`\n👁️  [VISION] Анализирую скриншот страницы...`);
        //     const page = await this.browserRuntime.ensurePage();
        //     const visionResult = await this.visionAnalyzer.analyzeScreenshot(
        //       page,
        //       task,
        //       `Шаг ${step}. ${hadRecentFailure ? 'Была ошибка на предыдущем шаге.' : 'Открыт попап.'}`
        //     );
        //     
        //     if (visionResult.description) {
        //       contextPacket.attentionHints.unshift(
        //         `👁️ ВИЗУАЛЬНЫЙ АНАЛИЗ: ${visionResult.description}`
        //       );
        //     }
        //     
        //     if (visionResult.suggestions.length > 0) {
        //       contextPacket.attentionHints.unshift(
        //         `💡 РЕКОМЕНДАЦИИ: ${visionResult.suggestions.join('; ')}`
        //       );
        //     }
        //     
        //     console.log(`👁️  [VISION] ${visionResult.description}`);
        //     if (visionResult.suggestions.length > 0) {
        //       console.log(`💡 [VISION] Рекомендации: ${visionResult.suggestions.join(', ')}`);
        //     }
        //   } catch (error) {
        //     console.error('[VISION] Ошибка анализа:', error);
        //   }
        // }
        
        // НОВОЕ: Извлекаем количество из задачи (например, "найди 3 вакансии")
        const quantityMatch = task.match(/(\d+)\s+(вакансий|вакансию|товаров|товара|элементов|элемента|результатов|результата)/i);
        if (quantityMatch && quantityMatch[1] && quantityMatch[2]) {
          const requiredCount = parseInt(quantityMatch[1]);
          const itemType = quantityMatch[2];
          contextPacket.attentionHints.unshift(
            `КРИТИЧЕСКИ ВАЖНО: Задача требует найти РОВНО ${requiredCount} ${itemType}. Веди счетчик найденных элементов. Не используй finish пока не найдешь все ${requiredCount}.`
          );
        }
        
        // НОВОЕ: На первом шаге добавляем ОБЯЗАТЕЛЬНОЕ планирование
        if (step === 1) {
          contextPacket.attentionHints.unshift(
            `🎯 ШАГ 1 - СОСТАВЬ ПЛАН:
Проанализируй задачу и составь план из 3-5 основных этапов.
Запиши план в thoughtSummary.
Пример: "План: 1) Изучить профиль 2) Найти вакансии 3) Откликнуться"

На следующих шагах следуй плану и отмечай прогресс.`
          );
        }
        
        // НОВОЕ: Добавляем подсказки из системы обучения
        const learningHints = this.siteLearner.getHints(snapshot.url, task);
        if (learningHints.length > 0) {
          contextPacket.attentionHints.unshift(...learningHints);
        }
        
        // ОТКЛЮЧЕНО: Рабочая память перегружает контекст
        // const memoryHints = this.workingMemory.generateHints();
        
        // ОТКЛЮЧЕНО: Подсказки о неудачных элементах - пусть агент сам учится
        // const failedElementsHints = this.failedElementsTracker.generateHints(step);
        
        // НОВОЕ: Анализируем поведение и добавляем подсказки при застревании
        if (this.history.length >= 5) {
          const loopDetection = this.behaviorAnalyzer.detectLoop(this.history);
          if (loopDetection.isLoop) {
            contextPacket.attentionHints.unshift(
              `⚠️ ОБНАРУЖЕН ЦИКЛ: ${loopDetection.pattern}. Выбери ДРУГОЙ подход или элемент!`
            );
          }
          
          const stuckDetection = this.behaviorAnalyzer.detectStuckOnPage(this.history);
          if (stuckDetection.isStuck) {
            contextPacket.attentionHints.unshift(
              `⚠️ ЗАСТРЯЛ на странице ${stuckDetection.stepCount} шагов. Попробуй навигацию или поиск.`
            );
          }
          
          const alternatives = this.behaviorAnalyzer.suggestAlternatives(this.history);
          if (alternatives.length > 0) {
            contextPacket.attentionHints.push(...alternatives.slice(0, 2));
          }
        }
        
        // НОВОЕ: Проверка зависания через StallDetector
        this.stallDetector.recordPage(snapshot.url, snapshot.elements.length, 0);
        const stallCheck = this.stallDetector.isStuck();
        if (stallCheck.stuck) {
          const warningMessage = this.stallDetector.getWarningMessage();
          contextPacket.attentionHints.unshift(warningMessage);
          
          this.logger.warn(`STEP ${step}: обнаружено зависание`, {
            reason: stallCheck.reason,
            severity: stallCheck.severity,
            totalRepetitions: this.stallDetector.getTotalRepetitions()
          });
        }
        
        const route = this.subAgentRouter.selectRoute(step, task, snapshot, this.history);
        this.logger.observation(
          `STEP ${step}: context compression`,
          {
            selected: `${contextPacket.compression.selectedElements}/${contextPacket.compression.totalElements}`,
            hints: contextPacket.attentionHints.slice(0, 2)
          },
          {
            selectedElements: contextPacket.compression.selectedElements,
            totalElements: contextPacket.compression.totalElements,
            attentionHints: contextPacket.attentionHints
          }
        );
        this.logger.observation(
          `STEP ${step}: sub-agent route`,
          { role: route.role, rationale: route.rationale },
          {
            role: route.role,
            rationale: route.rationale
          }
        );

        // НОВОЕ: Показываем визуальный дебаг - что видит агент
        if (!this.config.browser.headless) {
          try {
            const page = await this.browserRuntime.ensurePage();
            const visualDebugger = (this.browserRuntime as any).visualDebugger;
            if (visualDebugger) {
              // ОТКЛЮЧЕНО: Оверлей AGENT VISION мешает агенту
              // await visualDebugger.showAgentVision(
              //   page,
              //   contextPacket.rankedElements.slice(0, 10).map(el => ({
              //     id: el.id,
              //     score: el.score,
              //     reasons: el.reasons,
              //     text: el.text,
              //     inViewport: el.inViewport
              //   })),
              //   task
              // );
            }
          } catch (error) {
            // Ignore visual debug errors
          }
        }

        const decisionStartedAt = Date.now();
        let decision = await this.makeDecisionWithRetry(task, step, snapshot, contextPacket, route);
        decision = this.applyActionGuards(decision, snapshot, contextPacket, step);

        this.logger.decision(
          `STEP ${step}: решение агента`,
          {
            action: decision.action.name,
            args: decision.action.args,
            riskLevel: decision.riskLevel,
            requiresConfirmation: decision.requiresConfirmation,
            successCriteria: decision.successCriteria
          },
          {
            thoughtSummary: decision.thoughtSummary,
            reasoning: decision.reasoning,
            riskLevel: decision.riskLevel,
            requiresConfirmation: decision.requiresConfirmation,
            successCriteria: decision.successCriteria,
            action: decision.action
          }
        );
        this.logDecisionDigest(step, decision, snapshot);
        decisionMs = Date.now() - decisionStartedAt;

        if (decision.action.name === "finish") {
          const summary = this.extractFinishSummary(decision.action.args);
          
          // Красивый вывод завершения
          console.log('\n' + '═'.repeat(80));
          console.log('✅ ЗАДАЧА ЗАВЕРШЕНА');
          console.log('═'.repeat(80));
          console.log(`📊 Результат:\n${summary}`);
          console.log(`📈 Выполнено шагов: ${step}`);
          console.log(`⏱️  Время: ${Math.round((Date.now() - runStartedAt) / 1000)}с`);
          console.log('═'.repeat(80) + '\n');
          
          this.logger.success("Агент завершил задачу", { summary, step });
          stepOutcome = "finished";
          this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
          this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
          return this.finalizeTaskResult(
            {
              status: "completed",
              summary,
              stepsExecuted: step
            },
            runId,
            runStartedAt
          );
        }

        if (decision.action.name === "ask_user") {
          this.logger.warn("Агент просит ручное участие пользователя", {
            question: String(decision.action.args.question ?? "Нужна дополнительная информация")
          });
          this.pauseReason = "ask_user";
          this.pauseController.pause();
          this.logger.status("Ожидаю ручные действия в браузере", {
            resumeHint: "После выполнения действия нажми Enter или введи /resume"
          });
          stepOutcome = "ask_user_pause";
          this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
          this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
          continue;
        }

        const needsConfirmation = this.needsConfirmation(decision);
        if (needsConfirmation) {
          const request: PendingApproval = {
            requestId: crypto.randomUUID(),
            step,
            reason: "Потенциально рискованное действие",
            decision
          };

          // НОВОЕ: Показываем текущее действие визуально
          if (!this.config.browser.headless) {
            try {
              const page = await this.browserRuntime.ensurePage();
              const visualDebugger = (this.browserRuntime as any).visualDebugger;
              if (visualDebugger) {
                const actionText = `${decision.action.name.toUpperCase()}${decision.action.args.elementId ? ` → ${decision.action.args.elementId}` : ''}`;
                await visualDebugger.showCurrentAction(page, actionText, decision.action.args.elementId as string);
              }
            } catch (error) {
              // Ignore visual debug errors
            }
          }

          this.logger.approval("Требуется подтверждение действия", {
            requestId: request.requestId,
            reason: request.reason,
            action: request.decision.action,
            riskLevel: request.decision.riskLevel
          });

          const approved = await this.approvalGate.requestApproval(request);
          if (!approved) {
            this.logger.warn("Действие отклонено пользователем", {
              step,
              action: decision.action
            });
            stepOutcome = "approval_denied";
            this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
            this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
            continue;
          }
          this.logger.approval("Действие подтверждено пользователем", { step, action: decision.action });
        }

        let resultMessage = "";
        let actionSucceeded = false;
        let actionStartedAt = 0;
        try {
          if (this.shouldLogActionStart(decision.action)) {
            this.logger.action(`STEP ${step}: выполняю ${decision.action.name}`, {
              args: decision.action.args
            });
          }

          actionStartedAt = Date.now();
          
          // НОВОЕ: Показываем текущее действие визуально перед выполнением
          if (!this.config.browser.headless) {
            try {
              const page = await this.browserRuntime.ensurePage();
              const visualDebugger = (this.browserRuntime as any).visualDebugger;
              if (visualDebugger) {
                const actionText = `${decision.action.name.toUpperCase()}${decision.action.args.elementId ? ` → ${decision.action.args.elementId}` : ''}`;
                await visualDebugger.showCurrentAction(page, actionText, decision.action.args.elementId as string);
              }
            } catch (error) {
              // Ignore visual debug errors
            }
          }
          
          // НОВОЕ: Записываем действие в StallDetector
          this.stallDetector.recordAction(decision.action.name, decision.action.args);
          
          // НОВОЕ: Обработка действия remember (отключено - WorkingMemory удален)
          // if (decision.action.name === "remember") {
          //   ...
          // }
          
          const result = await this.tools.execute(decision.action);
          actionMs = Date.now() - actionStartedAt;
          resultMessage = result.message;
          actionSucceeded = result.ok;

          if (actionSucceeded) {
            
            // Красивый вывод успеха
            console.log(`✅ Успешно: ${resultMessage}\n`);
            
            // НОВОЕ: Записываем метрики успеха
            this.metricsCollector.recordSuccess(decision.action.name, actionMs);
            
            // НОВОЕ: Обучаемся на успешном действии
            try {
              this.siteLearner.learnFromSuccess(snapshot.url, decision.action, snapshot, resultMessage);
            } catch (error) {
              // Не прерываем выполнение если обучение не удалось
            }
            
            this.logger.success(
              `STEP ${step}: действие выполнено`,
              {
                action: decision.action.name,
                message: resultMessage
              },
              {
                action: decision.action.name,
                args: decision.action.args,
                message: resultMessage,
                data: undefined
              }
            );
          } else {
            // Красивый вывод ошибки
            console.log(`❌ Ошибка: ${resultMessage}\n`);
            
            // НОВОЕ: Записываем метрики неудачи
            this.metricsCollector.recordFailure(decision.action.name, resultMessage, actionMs);
            
            // НОВОЕ: Обучаемся на неудачном действии
            try {
              this.siteLearner.learnFromFailure(snapshot.url, decision.action, snapshot, resultMessage);
            } catch (error) {
              // Не прерываем
            }
            
            this.logger.warn(
              `STEP ${step}: действие завершилось ошибкой`,
              {
                action: decision.action.name,
                message: resultMessage
              },
              {
                action: decision.action.name,
                args: decision.action.args,
                message: resultMessage
              }
            );
          }
        } catch (error) {
          if (actionStartedAt > 0) {
            actionMs = Date.now() - actionStartedAt;
          }
          resultMessage = error instanceof Error ? error.message : "Unknown tool error";
          
          // Захват скриншота при ошибке
          const screenshotPath = await this.browserRuntime.captureScreenshot(`error_step${step}`);
          if (screenshotPath) {
            this.logger.status(`Screenshot captured: ${screenshotPath}`);
          }
          
          this.logger.error(
            `STEP ${step}: исключение при выполнении действия`,
            {
              action: decision.action.name,
              error: resultMessage,
              screenshot: screenshotPath
            },
            {
              action: decision.action.name,
              args: decision.action.args,
              error: resultMessage,
              screenshot: screenshotPath
            }
          );
        }

        this.history.push({
          step,
          decision,
          actionResult: resultMessage,
          actionSucceeded,
          observedUrl: snapshot.url,
          observedTitle: snapshot.title
        });

        if (actionSucceeded) {
          this.consecutiveFailures = 0;
        } else {
          this.consecutiveFailures += 1;
          const recovery = this.recoveryManager.buildPlan(decision, resultMessage, this.consecutiveFailures, this.history);

          this.logger.warn(
            `STEP ${step}: запуск recovery-плана`,
            {
              consecutiveFailures: this.consecutiveFailures,
              strategy: recovery.strategy,
              rationale: recovery.rationale,
              actions: this.buildRecoveryActionNames(recovery.actions)
            },
            {
              consecutiveFailures: this.consecutiveFailures,
              strategy: recovery.strategy,
              rationale: recovery.rationale,
              actions: recovery.actions
            }
          );

          if (recovery.shouldPause) {
            this.pauseReason = "recovery";
            this.pauseController.pause();
            this.logger.warn("Recovery перевел агента в паузу до ручной проверки.");
            this.logger.status("Ожидаю ручные действия в браузере", {
              resumeHint: "После проверки нажми Enter или введи /resume"
            });
            stepOutcome = "recovery_pause";
            this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
            this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
            continue;
          }

          const recovered = await this.executeRecoveryActions(step, recovery.actions);
          if (recovered) {
            this.consecutiveFailures = 0;
            this.metricsCollector.recordRecovery(true);
          } else {
            this.metricsCollector.recordRecovery(false);
          }
        }

        if (this.history.length > this.config.agent.maxHistoryItems) {
          this.history = this.history.slice(this.history.length - this.config.agent.maxHistoryItems);
        }

        await this.sleep(this.config.agent.stepDelayMs);
        stepOutcome = actionSucceeded ? "action_success" : "action_failed";
        this.logStepPhaseMetrics(step, runId, snapshotMs, decisionMs, actionMs, stepStartedAt, stepOutcome);
        this.warnOnSlowStep(step, stepStartedAt, stepOutcome);
      }

      this.logger.warn("Достигнут лимит шагов", {
        maxSteps: this.config.agent.maxSteps
      });

      return this.finalizeTaskResult(
        {
          status: "failed",
          summary: "Достигнут лимит шагов, задача не завершена.",
          stepsExecuted: this.config.agent.maxSteps
        },
        runId,
        runStartedAt
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown orchestrator error";
      
      // Захват скриншота при критической ошибке
      const screenshotPath = await this.browserRuntime.captureScreenshot('critical_error');
      if (screenshotPath) {
        this.logger.status(`Screenshot captured: ${screenshotPath}`);
      }
      
      this.logger.error("Критическая ошибка оркестратора", { error: message, screenshot: screenshotPath });
      return this.finalizeTaskResult(
        {
          status: "failed",
          summary: message,
          stepsExecuted: this.currentStep
        },
        runId,
        runStartedAt
      );
    } finally {
      this.running = false;
      this.currentTask = null;
      this.currentStep = 0;
      this.pauseReason = null;
      this.lastDecisionDigestSignature = null;
      this.repeatedDecisionDigestCount = 0;
      this.currentRunId = null;
      this.approvalGate.deny();
      
      // НОВОЕ: Выводим отчет по метрикам
      this.metricsCollector.printReport();
    }
  }

  public pause(): void {
    this.pauseReason = "manual";
    this.pauseController.pause();
    this.logger.status("Агент поставлен на паузу");
  }

  public resume(): void {
    this.pauseReason = null;
    this.pauseController.resume();
    this.logger.status("Агент продолжил выполнение");
  }

  public stop(): void {
    this.pauseReason = null;
    this.pauseController.stop();
    this.approvalGate.deny();
    this.logger.status("Запрошена остановка агента");
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getStatus(): OrchestratorStatus {
    return {
      running: this.running,
      paused: this.pauseController.isPaused(),
      pauseReason: this.pauseReason,
      stopped: this.pauseController.isStopped(),
      step: this.currentStep,
      runId: this.currentRunId,
      currentTask: this.currentTask,
      pendingApproval: this.approvalGate.getPending()
    };
  }

  private finalizeTaskResult(
    result: Omit<AgentTaskResult, "runId" | "elapsedMs">,
    runId: string,
    runStartedAt: number
  ): AgentTaskResult {
    const elapsedMs = Date.now() - runStartedAt;
    const stepsExecuted = Math.max(0, result.stepsExecuted);
    const avgStepMs = stepsExecuted > 0 ? Math.round(elapsedMs / stepsExecuted) : 0;

    this.logger.status("Метрики выполнения", {
      runId,
      status: result.status,
      elapsedMs,
      stepsExecuted,
      avgStepMs
    });

    return {
      ...result,
      runId,
      elapsedMs
    };
  }

  private async makeDecisionWithRetry(
    task: string,
    step: number,
    snapshot: Awaited<ReturnType<BrowserRuntime["getSnapshot"]>>,
    contextPacket: ReturnType<ContextEngine["build"]>,
    route: ReturnType<SubAgentRouter["selectRoute"]>
  ) {
    let lastError: unknown = null;
    const maxAttempts = this.config.agent.decisionRetryCount + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.modelGateway.decide({
          task,
          step,
          history: this.history,
          snapshot,
          contextPacket,
          route
        });
      } catch (error) {
        lastError = error;
        const hasNextAttempt = attempt < maxAttempts;
        const transient = this.isTransientDecisionError(error);
        const retryable = transient || this.config.agent.retryOnNonTransientDecisionErrors;
        const retryPlanned = hasNextAttempt && retryable;
        const retryDelayMs = retryPlanned ? this.resolveDecisionRetryDelayMs(attempt) : 0;
        this.logger.warn(`Ошибка принятия решения (попытка ${attempt})`, {
          error: error instanceof Error ? error.message : String(error),
          transient,
          retryPlanned,
          ...(retryPlanned ? { retryDelayMs } : {})
        });

        if (!retryPlanned) {
          break;
        }

        if (retryDelayMs > 0) {
          await this.sleep(retryDelayMs);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("Model decision failed");
  }

  private needsConfirmation(decision: { riskLevel: string; requiresConfirmation: boolean; action: { name: string; args: Record<string, unknown> } }): boolean {
    // remember - безопасное действие, не требует подтверждения
    if (decision.action.name === "remember") {
      return false;
    }
    
    if (decision.requiresConfirmation) {
      return true;
    }

    if (this.config.safety.requireConfirmationRiskLevels.includes(decision.riskLevel as never)) {
      return true;
    }

    const serializedArgs = JSON.stringify(decision.action.args).toLowerCase();
    return this.config.safety.keywordTriggers.some((keyword) => serializedArgs.includes(keyword.toLowerCase()));
  }

  private logDecisionDigest(step: number, decision: AgentDecision, snapshot: PageSnapshot): void {
    const digest = this.config.logging.console.decisionDigest;
    if (!digest.enabled) {
      return;
    }

    const signature = `${this.actionSignature(decision.action)}|${decision.successCriteria}`;
    let repeatCount: number | null = null;

    if (digest.mode === "on_change") {
      if (this.lastDecisionDigestSignature === signature) {
        this.repeatedDecisionDigestCount += 1;
        if (this.repeatedDecisionDigestCount % digest.repeatReminderEvery !== 0) {
          return;
        }
        repeatCount = this.repeatedDecisionDigestCount;
      } else {
        this.lastDecisionDigestSignature = signature;
        this.repeatedDecisionDigestCount = 1;
      }
    } else {
      if (this.lastDecisionDigestSignature === signature) {
        this.repeatedDecisionDigestCount += 1;
        repeatCount = this.repeatedDecisionDigestCount;
      } else {
        this.lastDecisionDigestSignature = signature;
        this.repeatedDecisionDigestCount = 1;
      }
    }

    const actionLabel = this.formatActionLabel(decision.action, snapshot);
    const thought = this.shorten(decision.thoughtSummary, digest.thoughtMaxLength);
    const why = this.shorten(decision.reasoning, digest.reasoningMaxLength);
    const target = this.shorten(decision.successCriteria, digest.successCriteriaMaxLength);

    // Красивый вывод шага
    console.log('\n' + '─'.repeat(80));
    console.log(`🤖 ШАГ ${step}`);
    console.log('─'.repeat(80));
    console.log(`💭 Мысль: ${thought}`);
    console.log(`🎯 Действие: ${actionLabel}`);
    console.log(`📍 Цель: ${target}`);
    console.log('─'.repeat(80) + '\n');
    
    this.logger.status(`STEP ${step}: план и причина`, {
      action: actionLabel,
      why,
      target,
      thought,
      ...(repeatCount ? { repeat: repeatCount } : {})
    });
  }

  private applyActionGuards(decision: AgentDecision, snapshot: PageSnapshot, contextPacket: ContextPacket, step: number): AgentDecision {
    let guarded = this.normalizeWaitAction(decision);
    if (!this.config.agent.guards.enabled) {
      return guarded;
    }

    guarded = this.normalizeActionElementReference(guarded, snapshot, contextPacket, step);

    if (guarded.action.name === "type") {
      const elementId = String(guarded.action.args.elementId ?? "").trim();
      const target = this.findElementByRef(snapshot, elementId);
      if (target && !this.isSnapshotElementTextEditable(target)) {
        this.logger.warn(`STEP ${step}: guard rewrote type -> click`, {
          reason: `element ${elementId} is not text-editable`,
          tag: target.tag,
          inputType: target.inputType ?? "-"
        });
        guarded = {
          ...guarded,
          action: {
            name: "click",
            args: { elementId }
          }
        };
      }
    }

    const sameActionStreak = this.countRecentSameActionStreak(guarded.action);
    if (guarded.action.name === "click" && sameActionStreak >= this.config.agent.guards.maxRepeatedActionBeforeRewrite) {
      const elementId = String(guarded.action.args.elementId ?? "").trim();
      const target = this.findElementByRef(snapshot, elementId);
      if (target?.href) {
        this.logger.warn(`STEP ${step}: guard rewrote repeated click -> navigate`, {
          streak: sameActionStreak + 1,
          elementId,
          href: target.href
        });
        guarded = {
          ...guarded,
          action: {
            name: "navigate",
            args: { url: target.href }
          }
        };
      }
    }

    if (guarded.action.name === "scroll" && sameActionStreak >= this.config.agent.guards.maxRepeatedScrollBeforeHotkey) {
      const direction = String(guarded.action.args.direction ?? "down").toLowerCase() === "up" ? "up" : "down";
      const breakKey = direction === "up" ? this.config.agent.guards.scrollBreakKeyUp : this.config.agent.guards.scrollBreakKeyDown;
      this.logger.warn(`STEP ${step}: guard rewrote repeated scroll -> press`, {
        streak: sameActionStreak + 1,
        breakKey
      });
      guarded = {
        ...guarded,
        action: {
          name: "press",
          args: { key: breakKey }
        }
      };
    }

    guarded = this.applyOscillationGuard(guarded, snapshot, contextPacket, step);

    return guarded;
  }

  private normalizeWaitAction(decision: AgentDecision): AgentDecision {
    if (decision.action.name !== "wait") {
      return decision;
    }

    const rawMs = decision.action.args.ms;
    if (typeof rawMs === "number" && Number.isFinite(rawMs)) {
      return decision;
    }

    const rawDuration = decision.action.args.duration;
    if (typeof rawDuration !== "number" || !Number.isFinite(rawDuration)) {
      return decision;
    }

    const ms = Math.max(0, Math.round(rawDuration <= 60 ? rawDuration * 1000 : rawDuration));
    return {
      ...decision,
      action: {
        ...decision.action,
        args: {
          ...decision.action.args,
          ms
        }
      }
    };
  }

  private normalizeActionElementReference(
    decision: AgentDecision,
    snapshot: PageSnapshot,
    contextPacket: ContextPacket,
    step: number
  ): AgentDecision {
    if (decision.action.name !== "click" && decision.action.name !== "type") {
      return decision;
    }

    const ref = String(decision.action.args.elementId ?? "").trim();
    if (!ref) {
      return decision;
    }

    const target = this.findElementByRef(snapshot, ref);
    if (target) {
      if (target.id !== ref) {
        this.logger.warn(`STEP ${step}: guard remapped element reference`, {
          from: ref,
          to: target.id
        });
        return {
          ...decision,
          action: {
            ...decision.action,
            args: {
              ...decision.action.args,
              elementId: target.id
            }
          }
        };
      }
      return decision;
    }

    if (decision.action.name === "type") {
      const fallback = contextPacket.rankedElements.find((item) => this.isSnapshotElementTextEditable(item));
      if (fallback) {
        this.logger.warn(`STEP ${step}: guard rewrote unknown type target`, {
          from: ref,
          to: fallback.id
        });
        return {
          ...decision,
          action: {
            ...decision.action,
            args: {
              ...decision.action.args,
              elementId: fallback.id
            }
          }
        };
      }
    }

    return decision;
  }

  private applyOscillationGuard(
    decision: AgentDecision,
    snapshot: PageSnapshot,
    contextPacket: ContextPacket,
    step: number
  ): AgentDecision {
    if (decision.action.name !== "click" && decision.action.name !== "navigate") {
      return decision;
    }

    const oscillation = this.detectUrlOscillation(snapshot.url);
    if (!oscillation.detected) {
      return decision;
    }

    const targetUrl = this.extractActionTargetUrl(decision.action, snapshot);
    if (!targetUrl) {
      return decision;
    }

    const normalizedTarget = this.normalizeUrlForLoop(targetUrl);
    if (!normalizedTarget || !oscillation.urls.has(normalizedTarget)) {
      return decision;
    }

    const breakout = this.findBreakoutNavigationTarget(snapshot, contextPacket, oscillation.urls);
    if (!breakout?.href) {
      return decision;
    }

    this.logger.warn(`STEP ${step}: guard rewrote oscillating action -> navigate`, {
      from: decision.action.name,
      target: normalizedTarget,
      to: breakout.href,
      reason: "URL oscillation detected"
    });

    return {
      ...decision,
      action: {
        name: "navigate",
        args: { url: breakout.href }
      }
    };
  }

  private findElementByRef(snapshot: PageSnapshot, elementRef: string): PageSnapshot["elements"][number] | undefined {
    if (!elementRef) {
      return undefined;
    }
    const byId = snapshot.elements.find((item) => item.id === elementRef);
    if (byId) {
      return byId;
    }
    return snapshot.elements.find((item) => item.domId && item.domId === elementRef);
  }

  private isSnapshotElementTextEditable(element: {
    tag: string;
    role: string;
    inputType?: string;
    disabled: boolean;
  }): boolean {
    if (element.disabled) {
      return false;
    }

    const tag = element.tag.toLowerCase();
    const role = element.role.toLowerCase();
    const inputType = (element.inputType ?? "text").toLowerCase();

    if (tag === "textarea") {
      return true;
    }

    if (tag === "input") {
      return this.config.browser.typeActionAllowedInputTypes.includes(inputType);
    }

    return ["textbox", "searchbox", "combobox"].includes(role);
  }

  private countRecentSameActionStreak(action: AgentAction): number {
    const recent = this.history.slice(-this.config.agent.guards.recentActionWindow);
    const targetSignature = this.actionSignature(action);
    let streak = 0;

    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const item = recent[index];
      if (!item) {
        continue;
      }

      if (this.actionSignature(item.decision.action) !== targetSignature) {
        break;
      }

      streak += 1;
    }

    return streak;
  }

  private detectUrlOscillation(currentUrl: string): { detected: boolean; urls: Set<string> } {
    const windowSize = this.config.context.loopHints.historyWindow;
    const threshold = this.config.context.loopHints.sameUrlThreshold;
    const recent = this.history.slice(-windowSize).map((item) => this.normalizeUrlForLoop(item.observedUrl));
    recent.push(this.normalizeUrlForLoop(currentUrl));

    const normalized = recent.filter((item): item is string => Boolean(item));
    if (normalized.length < threshold) {
      return { detected: false, urls: new Set(normalized) };
    }

    const unique = new Set(normalized);
    if (unique.size > 2) {
      return { detected: false, urls: unique };
    }

    let switches = 0;
    for (let index = 1; index < normalized.length; index += 1) {
      if (normalized[index] !== normalized[index - 1]) {
        switches += 1;
      }
    }

    const detected = switches >= Math.floor(normalized.length / 2);
    return { detected, urls: unique };
  }

  private extractActionTargetUrl(action: AgentAction, snapshot: PageSnapshot): string | null {
    if (action.name === "navigate") {
      const url = String(action.args.url ?? "").trim();
      return url || null;
    }

    if (action.name === "click") {
      const ref = String(action.args.elementId ?? "").trim();
      const target = this.findElementByRef(snapshot, ref);
      return target?.href ? String(target.href) : null;
    }

    return null;
  }

  private findBreakoutNavigationTarget(
    snapshot: PageSnapshot,
    contextPacket: ContextPacket,
    excludedUrls: Set<string>
  ): PageSnapshot["elements"][number] | undefined {
    const byId = new Map(snapshot.elements.map((item) => [item.id, item]));
    const ordered = contextPacket.rankedElements
      .map((item) => byId.get(item.id))
      .filter((item): item is PageSnapshot["elements"][number] => Boolean(item));

    const rest = snapshot.elements.filter((item) => !ordered.some((picked) => picked.id === item.id));
    const candidates = [...ordered, ...rest];

    const preferred = candidates.find((item) => {
      if (!item.href || item.disabled) {
        return false;
      }
      const normalized = this.normalizeUrlForLoop(item.href);
      if (!normalized || excludedUrls.has(normalized)) {
        return false;
      }
      const region = (item.region ?? "unknown").toLowerCase();
      return region !== "header" && region !== "footer" && region !== "nav";
    });
    if (preferred) {
      return preferred;
    }

    return candidates.find((item) => {
      if (!item.href || item.disabled) {
        return false;
      }
      const normalized = this.normalizeUrlForLoop(item.href);
      return Boolean(normalized && !excludedUrls.has(normalized));
    });
  }

  private normalizeUrlForLoop(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) {
      return "";
    }

    try {
      const parsed = new URL(trimmed);
      return `${parsed.origin}${parsed.pathname}`.toLowerCase();
    } catch {
      return trimmed.split("#")[0]?.split("?")[0]?.toLowerCase() ?? "";
    }
  }

  private actionSignature(action: AgentAction): string {
    return `${action.name}:${this.stableStringify(action.args)}`;
  }

  private stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.stableStringify(item)).join(",")}]`;
    }

    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${this.stableStringify(nested)}`).join(",")}}`;
  }

  private formatActionLabel(action: AgentAction, snapshot?: PageSnapshot): string {
    if (action.name === "navigate") {
      const url = String(action.args.url ?? "").trim();
      return url ? `navigate -> ${url}` : "navigate";
    }

    if (action.name === "click") {
      const elementId = String(action.args.elementId ?? "").trim();
      if (elementId && snapshot) {
        const element = this.findElementByRef(snapshot, elementId);
        if (element) {
          const text = element.text || element.ariaLabel || element.placeholder || '';
          const preview = this.shorten(text, 60);
          return preview ? `click ${elementId} "${preview}"` : `click ${elementId}`;
        }
      }
      return elementId ? `click ${elementId}` : "click";
    }

    if (action.name === "type") {
      const elementId = String(action.args.elementId ?? "").trim();
      const text = String(action.args.text ?? "");
      const preview = this.shorten(text.replace(/\s+/g, " ").trim(), 40);
      return elementId ? `type ${elementId}: "${preview}"` : `type "${preview}"`;
    }

    if (action.name === "press") {
      return `press ${String(action.args.key ?? "Enter")}`;
    }

    if (action.name === "scroll") {
      const direction = String(action.args.direction ?? "down");
      const amount = Number(action.args.amount ?? 0);
      return `scroll ${direction} ${Number.isFinite(amount) ? Math.abs(amount) : "-"}`;
    }

    if (action.name === "wait") {
      const raw = action.args.ms ?? action.args.duration ?? 0;
      const ms = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
      return `wait ${ms}ms`;
    }

    if (action.name === "ask_user") {
      return "ask_user";
    }

    return action.name;
  }

  private shorten(value: string, maxLength: number): string {
    const normalized = value.replace(/\s+/g, " ").trim();
    if (normalized.length <= maxLength) {
      return normalized;
    }
    return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
  }

  private resolveDecisionRetryDelayMs(failedAttempt: number): number {
    return computeBoundedBackoffDelayMs({
      baseDelayMs: this.config.agent.decisionRetryBaseDelayMs,
      attempt: failedAttempt,
      multiplier: this.config.agent.decisionRetryBackoffMultiplier,
      maxDelayMs: this.config.agent.maxDecisionRetryDelayMs,
      jitterRatio: this.config.agent.decisionRetryJitterRatio
    });
  }

  private isTransientDecisionError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    const message = error.message.toLowerCase();
    return this.config.model.transientErrorKeywords.some((keyword) => message.includes(keyword.toLowerCase()));
  }

  private warnOnSlowStep(step: number, stepStartedAtMs: number, outcome: string): void {
    const elapsedMs = Date.now() - stepStartedAtMs;
    if (elapsedMs < this.config.agent.slowStepWarnMs) {
      return;
    }

    this.logger.warn(`STEP ${step}: медленный шаг`, {
      elapsedMs,
      thresholdMs: this.config.agent.slowStepWarnMs,
      outcome
    });
  }

  private logStepPhaseMetrics(
    step: number,
    runId: string,
    snapshotMs: number,
    decisionMs: number,
    actionMs: number,
    stepStartedAtMs: number,
    outcome: string
  ): void {
    const totalMs = Math.max(0, Date.now() - stepStartedAtMs);
    this.logger.observation("Метрики шага", {
      runId,
      step,
      snapshotMs: Math.max(0, Math.round(snapshotMs)),
      decisionMs: Math.max(0, Math.round(decisionMs)),
      actionMs: Math.max(0, Math.round(actionMs)),
      totalMs,
      outcome
    });
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private buildElementMonitorPreview(snapshot: Awaited<ReturnType<BrowserRuntime["getSnapshot"]>>): string[] {
    return snapshot.elements.slice(0, 3).map((element) => {
      const label = element.text || element.ariaLabel || element.placeholder || element.href || element.id;
      return `${element.id}:${element.role}:${label}`;
    });
  }

  private buildRecoveryActionNames(actions: AgentAction[]): string[] {
    return actions.map((action) => action.name);
  }

  private shouldLogActionStart(action: AgentAction): boolean {
    return this.config.logging.console.actionStartLogActions.includes(action.name);
  }

  private extractFinishSummary(args: Record<string, unknown>): string {
    const preferredKeys = ["summary", "text", "result", "message"];
    for (const key of preferredKeys) {
      const value = args[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }

    return "Задача завершена агентом.";
  }

  private async executeRecoveryActions(step: number, actions: AgentAction[]): Promise<boolean> {
    if (actions.length === 0) {
      return false;
    }

    let successCount = 0;
    for (const action of actions) {
      try {
        const result = await this.tools.execute(action);
        if (result.ok) {
          successCount += 1;
          this.logger.success(`STEP ${step}: recovery action success`, {
            action: action.name,
            message: result.message
          });
        } else {
          this.logger.warn(`STEP ${step}: recovery action failed`, {
            action: action.name,
            message: result.message
          });
        }
      } catch (error) {
        this.logger.error(`STEP ${step}: recovery action exception`, {
          action: action.name,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    return successCount > 0;
  }
}
