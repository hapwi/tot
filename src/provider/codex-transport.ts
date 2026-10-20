import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

// Adapted from the MIT T3 stdio/protocol client. See vendor/t3-runtime/SOURCE.json.
export class CodexTransport extends EventEmitter {
  pending;
  counter;
  buffer;
  closed;
  child;

  constructor({ executable, home, cwd, launchArgv = [] }) {
    super();
    const env = { ...process.env, CODEX_HOME: home };
    for (const key of Object.keys(env)) if (/^(T3_|T3CODE_)/.test(key)) delete env[key];
    this.pending = new Map(); this.counter = 0; this.buffer = ''; this.closed = false;
    this.child = spawn(executable, ['app-server', ...launchArgv, '--listen', 'stdio://'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.read(chunk));
    this.child.on('error', () => this.fail('The pinned provider process could not start.'));
    this.child.on('exit', () => this.fail('The provider connection closed. Reconcile accepted input before retrying.'));
  }
  read(chunk) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > 4 * 1024 * 1024) return this.close();
    let end;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { this.close(); return; }
      if (message.method) this.emit(message.id == null ? 'notification' : 'request', message);
      else {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) pending.reject(Object.assign(new Error(publicProviderError(message.error)), { rpcCode: message.error.code, nonAccepted: true }));
        else pending.resolve(message.result);
      }
    }
  }
  write(message) {
    const line = JSON.stringify(message) + '\n';
    if (this.closed || Buffer.byteLength(line) > 1024 * 1024 || this.child.stdin.writableLength > 2 * 1024 * 1024) throw new Error('The provider transport is unavailable or its bounded write queue is full.');
    this.child.stdin.write(line);
  }
  request(method: string        , params: { clientInfo: { name: string; title: string; version: string; }; }                                                                    , timeout = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++this.counter;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Provider acceptance is uncertain after a timeout. Do not resend automatically.')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  notify(method: string        , params: undefined           ) { this.write({ method, ...(params === undefined ? {} : { params }) }); }
  respond(id, result) { this.write({ id, result }); }
  reject(id) { this.write({ id, error: { code: -32601, message: 'This request is not available in Tot.' } }); }
  fail(message: string|undefined                  ) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(message)); }
    this.pending.clear(); this.emit('closed');
  }
  close() { this.fail('Provider transport closed. Accepted input must be reconciled.'); this.child.kill('SIGTERM'); }
}

// Keep bounded public RPC diagnostics, never raw error.data, stderr or frames.
function publicProviderError(error: { message: string; }                      ) {
  const message = typeof error.message === 'string' ? error.message.split(/\r?\n/)[0] : 'The provider rejected this operation.';
  return message.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+/gi, '[redacted]').slice(0, 600);
}
