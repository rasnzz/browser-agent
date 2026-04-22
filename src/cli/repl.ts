import readline from "node:readline";
import chalk from "chalk";
import { RuntimeConfig } from "../config/types.js";
import { ConsoleLogger } from "../telemetry/consoleLogger.js";
import { AgentOrchestrator } from "../core/orchestrator.js";
import { ApprovalGate } from "../core/approvalGate.js";
import { BrowserRuntime } from "../browser/browserRuntime.js";

export class AgentCli {
  private rl: readline.Interface;
  private activeTask: Promise<void> | null = null;

  public constructor(
    private readonly config: RuntimeConfig,
    private readonly logger: ConsoleLogger,
    private readonly orchestrator: AgentOrchestrator,
    private readonly approvalGate: ApprovalGate,
    private readonly browserRuntime: BrowserRuntime
  ) {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: chalk.cyan.bold('agent> ')
    });
  }

  public async run(): Promise<void> {
    this.printBanner();

    this.approvalGate.on("pending", () => {
      console.log(chalk.yellow.bold('\n⚠️  ТРЕБУЕТСЯ ПОДТВЕРЖДЕНИЕ'));
      console.log(chalk.yellow('Введите /approve для подтверждения или /deny для отмены\n'));
      this.rl.prompt();
    });

    this.rl.on("line", (line) => {
      void this.handleLine(line.trim());
    });

    this.rl.on("close", async () => {
      console.log(chalk.gray('\n👋 Завершаю работу...'));
      this.orchestrator.stop();
      await this.browserRuntime.stop();
      this.logger.close();
      process.exit(0);
    });

    process.on("SIGINT", () => {
      this.rl.close();
    });

    this.rl.prompt();
  }

  private async handleLine(raw: string): Promise<void> {
    if (!raw) {
      const status = this.orchestrator.getStatus();
      if (status.running && status.paused && !status.pendingApproval && status.pauseReason !== "manual") {
        console.log(chalk.green('▶️  Продолжаю выполнение...'));
        this.orchestrator.resume();
      }
      this.rl.prompt();
      return;
    }

    if (raw === "/help") {
      this.printHelp();
      this.rl.prompt();
      return;
    }

    if (raw === "/pause") {
      console.log(chalk.yellow('⏸️  Агент поставлен на паузу'));
      this.orchestrator.pause();
      this.rl.prompt();
      return;
    }

    if (raw === "/resume" || raw === "/continue") {
      console.log(chalk.green('▶️  Продолжаю выполнение...'));
      this.orchestrator.resume();
      this.rl.prompt();
      return;
    }

    if (raw === "/stop") {
      console.log(chalk.red('⏹️  Остановка задачи...'));
      this.orchestrator.stop();
      this.rl.prompt();
      return;
    }

    if (raw === "/status") {
      this.printStatus();
      this.rl.prompt();
      return;
    }

    if (raw === "/approve") {
      console.log(chalk.green('✅ Действие подтверждено'));
      this.approvalGate.approve();
      this.rl.prompt();
      return;
    }

    if (raw === "/deny") {
      console.log(chalk.red('❌ Действие отклонено'));
      this.approvalGate.deny();
      this.rl.prompt();
      return;
    }

    // Распознавание простых ответов да/нет
    const lowerRaw = raw.toLowerCase();
    let status = this.orchestrator.getStatus();
    if (status.pendingApproval) {
      if (lowerRaw === "да" || lowerRaw === "yes" || lowerRaw === "y" || lowerRaw === "д") {
        console.log(chalk.green('✅ Действие подтверждено'));
        this.approvalGate.approve();
        this.rl.prompt();
        return;
      }
      if (lowerRaw === "нет" || lowerRaw === "no" || lowerRaw === "n" || lowerRaw === "н") {
        console.log(chalk.red('❌ Действие отклонено'));
        this.approvalGate.deny();
        this.rl.prompt();
        return;
      }
    }

    if (raw === "/exit") {
      this.rl.close();
      return;
    }

    if (raw.startsWith("/run ")) {
      const task = raw.slice(5).trim();
      if (!task) {
        console.log(chalk.red('❌ Укажите задачу после /run'));
        this.rl.prompt();
        return;
      }
      await this.startTask(task);
      this.rl.prompt();
      return;
    }

    status = this.orchestrator.getStatus();
    if (!status.running) {
      await this.startTask(raw);
      this.rl.prompt();
      return;
    }

    console.log(chalk.red(`❌ Неизвестная команда: ${raw}`));
    console.log(chalk.gray('Введите /help для справки'));
    this.rl.prompt();
  }

  private async startTask(task: string): Promise<void> {
    if (this.activeTask) {
      console.log(chalk.red('❌ Задача уже выполняется'));
      return;
    }

    console.log(chalk.cyan('\n' + '═'.repeat(60)));
    console.log(chalk.cyan.bold('🚀 ЗАПУСК ЗАДАЧИ'));
    console.log(chalk.white(`📝 ${task}`));
    console.log(chalk.cyan('═'.repeat(60) + '\n'));

    this.activeTask = (async () => {
      const result = await this.orchestrator.runTask(task);
      
      console.log(chalk.cyan('\n' + '═'.repeat(60)));
      console.log(chalk.cyan.bold('✨ ЗАДАЧА ЗАВЕРШЕНА'));
      console.log(chalk.white(`Статус: ${result.status}`));
      console.log(chalk.white(`Шагов выполнено: ${result.stepsExecuted}`));
      
      if (result.summary) {
        console.log(chalk.cyan('\n' + '─'.repeat(60)));
        console.log(chalk.green.bold('📝 ОТВЕТ АГЕНТА:'));
        console.log(chalk.white(result.summary));
        console.log(chalk.cyan('─'.repeat(60)));
      }
      
      console.log(chalk.cyan('═'.repeat(60) + '\n'));
    })()
      .catch((error: unknown) => {
        console.log(chalk.red('\n' + '═'.repeat(60)));
        console.log(chalk.red.bold('❌ ОШИБКА'));
        console.log(chalk.red(error instanceof Error ? error.message : String(error)));
        console.log(chalk.red('═'.repeat(60) + '\n'));
      })
      .finally(() => {
        this.activeTask = null;
      });
  }

  private printBanner(): void {
    console.clear();
    console.log(chalk.cyan.bold(`
╔═══════════════════════════════════════════════════════════════╗
║                                                               ║
║   ███████╗███╗   ███╗ █████╗ ██████╗ ████████╗               ║
║   ██╔════╝████╗ ████║██╔══██╗██╔══██╗╚══██╔══╝               ║
║   ███████╗██╔████╔██║███████║██████╔╝   ██║                  ║
║   ╚════██║██║╚██╔╝██║██╔══██║██╔══██╗   ██║                  ║
║   ███████║██║ ╚═╝ ██║██║  ██║██║  ██║   ██║                  ║
║   ╚══════╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝                  ║
║                                                               ║
║              🤖 BROWSER AGENT v1.0.0                          ║
║                                                               ║
╚═══════════════════════════════════════════════════════════════╝
    `));
    
    console.log(chalk.white.bold('Автономный AI-агент для управления браузером\n'));
    
    console.log(chalk.gray('┌─────────────────────────────────────────────────────────────┐'));
    console.log(chalk.gray('│') + chalk.green(' ✓ ') + chalk.white('Полная автономность - агент сам принимает решения     ') + chalk.gray('│'));
    console.log(chalk.gray('│') + chalk.green(' ✓ ') + chalk.white('Работа с любыми сайтами без хардкода                  ') + chalk.gray('│'));
    console.log(chalk.gray('│') + chalk.green(' ✓ ') + chalk.white('Автоматическое восстановление после ошибок            ') + chalk.gray('│'));
    console.log(chalk.gray('│') + chalk.green(' ✓ ') + chalk.white('Веб-интерфейс: ') + chalk.cyan('http://localhost:3000') + chalk.white('                  ') + chalk.gray('│'));
    console.log(chalk.gray('└─────────────────────────────────────────────────────────────┘\n'));
    
    console.log(chalk.yellow.bold('📋 БЫСТРЫЙ СТАРТ:\n'));
    console.log(chalk.white('  Просто введите задачу или используйте команду /run:\n'));
    console.log(chalk.cyan('  Пример: ') + chalk.white('Найди информацию о погоде'));
    console.log(chalk.cyan('  Пример: ') + chalk.white('/run Открой википедию и найди статью про искусственный интеллект\n'));
    
    console.log(chalk.gray('Введите /help для списка всех команд\n'));
  }

  private printHelp(): void {
    console.log(chalk.cyan('\n╔═══════════════════════════════════════════════════════════════╗'));
    console.log(chalk.cyan('║') + chalk.white.bold('                      КОМАНДЫ УПРАВЛЕНИЯ                       ') + chalk.cyan('║'));
    console.log(chalk.cyan('╚═══════════════════════════════════════════════════════════════╝\n'));
    
    console.log(chalk.yellow.bold('🎯 Основные команды:\n'));
    console.log(chalk.cyan('  /run <задача>  ') + chalk.gray('- Запустить новую задачу'));
    console.log(chalk.cyan('  <задача>       ') + chalk.gray('- Запустить задачу (если агент не занят)'));
    console.log(chalk.cyan('  /status        ') + chalk.gray('- Показать текущий статус\n'));
    
    console.log(chalk.yellow.bold('⏯️  Управление выполнением:\n'));
    console.log(chalk.cyan('  /pause         ') + chalk.gray('- Поставить агента на паузу'));
    console.log(chalk.cyan('  /resume        ') + chalk.gray('- Продолжить выполнение'));
    console.log(chalk.cyan('  /continue      ') + chalk.gray('- Алиас для /resume'));
    console.log(chalk.cyan('  /stop          ') + chalk.gray('- Остановить текущую задачу\n'));
    
    console.log(chalk.yellow.bold('🛡️  Безопасность:\n'));
    console.log(chalk.cyan('  /approve       ') + chalk.gray('- Подтвердить рискованное действие'));
    console.log(chalk.cyan('  /deny          ') + chalk.gray('- Отклонить рискованное действие\n'));
    
    console.log(chalk.yellow.bold('ℹ️  Прочее:\n'));
    console.log(chalk.cyan('  /help          ') + chalk.gray('- Показать эту справку'));
    console.log(chalk.cyan('  /exit          ') + chalk.gray('- Завершить программу'));
    console.log(chalk.cyan('  Enter          ') + chalk.gray('- Продолжить после паузы\n'));
  }

  private printStatus(): void {
    const status = this.orchestrator.getStatus();
    
    console.log(chalk.cyan('\n╔═══════════════════════════════════════════════════════════════╗'));
    console.log(chalk.cyan('║') + chalk.white.bold('                      ТЕКУЩИЙ СТАТУС                           ') + chalk.cyan('║'));
    console.log(chalk.cyan('╚═══════════════════════════════════════════════════════════════╝\n'));
    
    const runningStatus = status.running ? chalk.green('✓ Выполняется') : chalk.gray('○ Ожидание');
    const pausedStatus = status.paused ? chalk.yellow('⏸ На паузе') : chalk.gray('▶ Активен');
    const stoppedStatus = status.stopped ? chalk.red('⏹ Остановлен') : chalk.gray('○ Работает');
    
    console.log(chalk.white('  Состояние:     ') + runningStatus);
    console.log(chalk.white('  Пауза:         ') + pausedStatus);
    console.log(chalk.white('  Остановка:     ') + stoppedStatus);
    console.log(chalk.white('  Текущий шаг:   ') + chalk.cyan(status.step || '-'));
    console.log(chalk.white('  Задача:        ') + chalk.cyan(status.currentTask || 'Нет активной задачи'));
    
    if (status.pauseReason) {
      console.log(chalk.white('  Причина паузы: ') + chalk.yellow(status.pauseReason));
    }
    
    if (status.pendingApproval) {
      console.log(chalk.yellow('\n  ⚠️  Ожидается подтверждение действия'));
    }
    
    console.log();
  }
}
