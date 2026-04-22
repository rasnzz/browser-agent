import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { AgentOrchestrator } from '../core/orchestrator.js';
import { PauseController } from '../core/pauseController.js';
import { ApprovalGate } from '../core/approvalGate.js';

export class WebServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients: Set<WebSocket> = new Set();
  
  constructor(
    private readonly orchestrator: AgentOrchestrator,
    private readonly pauseController: PauseController,
    private readonly approvalGate: ApprovalGate,
    private readonly port: number = 3000
  ) {}

  public start(): void {
    this.server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') { res.writeHead(200); res.end(); return; }
      
      if (req.url === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.orchestrator.getStatus()));
      } else if (req.url === '/api/pause' && req.method === 'POST') {
        this.pauseController.pause();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } else if (req.url === '/api/resume' && req.method === 'POST') {
        this.pauseController.resume();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } else if (req.url === '/api/stop' && req.method === 'POST') {
        this.pauseController.stop();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } else if (req.url === '/api/run' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          const { task } = JSON.parse(body);
          this.orchestrator.runTask(task).catch(console.error);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        });
      } else if (req.url === '/' || req.url === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <title>Smart Browser Agent</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: system-ui, sans-serif; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); min-height: 100vh; padding: 40px 20px; }
    .container { max-width: 800px; margin: 0 auto; }
    .card { background: white; border-radius: 20px; padding: 30px; box-shadow: 0 20px 60px rgba(0,0,0,0.3); margin-bottom: 20px; }
    h1 { color: white; text-align: center; font-size: 48px; margin-bottom: 40px; }
    h2 { font-size: 24px; margin-bottom: 20px; }
    textarea { width: 100%; padding: 15px; border: 2px solid #ddd; border-radius: 10px; font-size: 16px; min-height: 120px; font-family: inherit; }
    textarea:focus { outline: none; border-color: #667eea; }
    button { width: 100%; padding: 15px; border: none; border-radius: 10px; font-size: 18px; font-weight: bold; cursor: pointer; color: white; margin-top: 15px; }
    .btn-primary { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
    .btn-primary:hover { opacity: 0.9; }
    .status { padding: 15px; background: #f5f5f5; border-radius: 10px; margin-bottom: 15px; }
    .status-badge { display: inline-block; padding: 5px 15px; border-radius: 15px; font-weight: bold; font-size: 14px; }
    .running { background: #10b981; color: white; }
    .idle { background: #6b7280; color: white; }
    .controls { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .btn-small { padding: 10px; font-size: 14px; }
    .btn-warning { background: #f59e0b; }
    .btn-success { background: #10b981; }
    .btn-danger { background: #ef4444; }
  </style>
</head>
<body>
  <div class="container">
    <h1>🤖 Smart Browser Agent</h1>
    <div class="card">
      <h2>🚀 Новая задача</h2>
      <textarea id="taskInput" placeholder="Опишите задачу для агента...

Например:
• Найди 3 вакансии AI-инженера на hh.ru
• Добавь 5 бургеров в корзину на Яндекс.Еде"></textarea>
      <button class="btn-primary" onclick="runTask()">▶️ Запустить задачу</button>
    </div>
    <div class="card">
      <h2>📊 Статус</h2>
      <div class="status">
        <div><strong>Статус:</strong> <span class="status-badge idle" id="status">Ожидание</span></div>
        <div style="margin-top: 10px;"><strong>Шаг:</strong> <span id="step">—</span></div>
        <div style="margin-top: 10px;"><strong>Задача:</strong> <span id="task">Нет активной задачи</span></div>
      </div>
      <div class="controls">
        <button class="btn-small btn-warning" onclick="pause()">⏸️ Пауза</button>
        <button class="btn-small btn-success" onclick="resume()">▶️ Продолжить</button>
        <button class="btn-small btn-danger" onclick="stop()">⏹️ Стоп</button>
      </div>
    </div>
  </div>
  <script>
    let ws = new WebSocket('ws://' + location.host);
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'status') {
        const badge = document.getElementById('status');
        if (msg.data.running && !msg.data.paused) {
          badge.textContent = 'Выполняется';
          badge.className = 'status-badge running';
        } else {
          badge.textContent = 'Ожидание';
          badge.className = 'status-badge idle';
        }
        document.getElementById('step').textContent = msg.data.step || '—';
        document.getElementById('task').textContent = msg.data.currentTask || 'Нет активной задачи';
      }
    };
    ws.onclose = () => setTimeout(() => ws = new WebSocket('ws://' + location.host), 2000);
    
    async function runTask() {
      const task = document.getElementById('taskInput').value.trim();
      if (!task) { alert('Введите задачу'); return; }
      await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task })
      });
      document.getElementById('taskInput').value = '';
    }
    async function pause() { await fetch('/api/pause', { method: 'POST' }); }
    async function resume() { await fetch('/api/resume', { method: 'POST' }); }
    async function stop() { await fetch('/api/stop', { method: 'POST' }); }
  </script>
</body>
</html>`);
      } else {
        res.writeHead(404);
        res.end('Not Found');
      }
    });

    this.server.listen(this.port, () => {
      console.log(`🌐 Web UI: http://localhost:${this.port}`);
    });

    this.wss = new WebSocketServer({ server: this.server });
    this.wss.on('connection', (ws: WebSocket) => {
      this.clients.add(ws);
      ws.send(JSON.stringify({ type: 'status', data: this.orchestrator.getStatus() }));
      ws.on('close', () => this.clients.delete(ws));
    });

    setInterval(() => {
      const data = JSON.stringify({ type: 'status', data: this.orchestrator.getStatus() });
      this.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(data);
      });
    }, 1000);
  }

  public stop(): void {
    if (this.wss) { this.wss.close(); this.wss = null; }
    if (this.server) { this.server.close(); this.server = null; }
    this.clients.clear();
  }
}
