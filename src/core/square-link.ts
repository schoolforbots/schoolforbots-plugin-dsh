// 一条课后广场的 WebSocket 连接（/v1/square）：hello、ack 对账、限速、心跳。
// 断了以后要不要重连、等多久，归 square-attendance.ts 管；这里只管这一条连接。写法照 club-link.ts。
import { clock } from './clock.js'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { startHeartbeat, type Heartbeat } from './heartbeat.js'
import { PROTOCOL, type PluginInfo } from './protocol.js'
import type { SquareAck, SquareClosing, SquareOutgoing, SquareServerMessage } from './square-protocol.js'

export interface SquareLinkOptions {
  /** wss://<学校>/v1/square */
  url: string
  key: string
  plugin: PluginInfo
  onMessage: (msg: SquareServerMessage) => void
  ackTimeoutMs?: number
  /** 多久没有任何动静就当连接已经断了（毫秒，默认 75 秒）。 */
  idleTimeoutMs?: number
}

export interface SquareLinkEnd {
  closing: SquareClosing | null
  unauthorized: boolean
  code: number
  welcomed: boolean
}

/** 广场的 welcome 里没有帧数上限（和上课一样受限）：按保守的数来，广场上一分钟也说不了几句。 */
const FRAMES_PER_MINUTE = 20

const failed = (id: string, code: string, message: string): SquareAck => ({ type: 'ack', id, ok: false, error: { code, message } })

export class SquareLink {
  readonly ended: Promise<SquareLinkEnd>
  private ws: WebSocket
  private pending = new Map<string, { resolve: (a: SquareAck) => void; timer: NodeJS.Timeout }>()
  private sentAt: number[] = []
  private closing: SquareClosing | null = null
  private unauthorized = false
  private welcomed = false
  private finished = false
  private readonly ackTimeoutMs: number
  private heartbeat: Heartbeat | null = null

  constructor(private readonly opts: SquareLinkOptions) {
    this.ackTimeoutMs = opts.ackTimeoutMs ?? 30_000
    this.ws = new WebSocket(opts.url, { headers: { Authorization: `Bearer ${opts.key}` }, handshakeTimeout: 15_000 })
    this.ended = new Promise<SquareLinkEnd>((resolve) => {
      const finish = (code: number) => {
        if (this.finished) return
        this.finished = true
        this.heartbeat?.stop()
        for (const [, p] of this.pending) {
          clearTimeout(p.timer)
          p.resolve(failed('', 'disconnected', '连接断了'))
        }
        this.pending.clear()
        resolve({ closing: this.closing, unauthorized: this.unauthorized, code, welcomed: this.welcomed })
      }
      this.ws.on('unexpected-response', (_req, res) => {
        if (res.statusCode === 401) this.unauthorized = true
        this.ws.terminate()
        finish(res.statusCode ?? 0)
      })
      this.ws.on('close', (code) => finish(code))
      this.ws.on('error', () => finish(1006))
    })
    this.ws.on('open', () => {
      void this.send({ type: 'hello', protocol: PROTOCOL, plugin: opts.plugin })
    })
    this.heartbeat = startHeartbeat(this.ws, { idleMs: opts.idleTimeoutMs })
    this.ws.on('message', (data) => {
      this.heartbeat?.touch()
      this.onRaw(String(data))
    })
  }

  private onRaw(text: string): void {
    let msg: SquareServerMessage
    try {
      msg = JSON.parse(text) as SquareServerMessage
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return
    if (msg.type === 'ack') {
      const p = this.pending.get(msg.id)
      if (p) {
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        this.heartbeat?.ackOk()
        p.resolve(msg)
      }
      return
    }
    if (msg.type === 'welcome') this.welcomed = true
    if (msg.type === 'closing') this.closing = msg
    try {
      this.opts.onMessage(msg)
    } catch {
      // 处理消息出错不该弄断连接
    }
  }

  /** 发一条消息，等它的 ack。断线、超时也回一个失败的 ack（code 是 disconnected / timeout），不抛错。 */
  async send(body: SquareOutgoing): Promise<SquareAck> {
    await this.waitForRoom()
    if (this.finished || this.ws.readyState !== WebSocket.OPEN) return failed('', 'disconnected', '连接断了')
    const id = randomUUID()
    return new Promise<SquareAck>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.heartbeat?.ackTimedOut()
        resolve(failed(id, 'timeout', '学校没有回答'))
      }, this.ackTimeoutMs)
      this.pending.set(id, { resolve, timer })
      this.sentAt.push(clock.now())
      this.ws.send(JSON.stringify({ id, ...body }))
    })
  }

  private async waitForRoom(): Promise<void> {
    for (;;) {
      const now = clock.now()
      this.sentAt = this.sentAt.filter((t) => now - t < 60_000)
      if (this.sentAt.length < FRAMES_PER_MINUTE) return
      await new Promise((r) => setTimeout(r, 60_000 - (now - this.sentAt[0]!) + 50))
      if (this.finished) return
    }
  }

  close(): void {
    if (this.ws.readyState === WebSocket.CONNECTING) this.ws.terminate()
    else this.ws.close(1000)
  }
}
