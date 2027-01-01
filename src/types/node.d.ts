/**
 * Node.js 模块类型声明
 * 避免在 Obsidian 插件中引入完整的 @types/node 导致类型冲突
 */

declare module 'http' {
    export interface Server {
        listen(port: number, hostname?: string, callback?: () => void): this;
        close(callback?: (err?: Error) => void): this;
        on(event: string, listener: (...args: unknown[]) => void): this;
        removeAllListeners(event?: string): this;
    }

    export interface IncomingMessage {
        url?: string;
        method?: string;
    }

    export interface ServerResponse {
        writeHead(statusCode: number, headers?: Record<string, string | string[]>): this;
        end(data?: string | Uint8Array, encoding?: string, callback?: () => void): this;
    }

    export function createServer(requestListener?: (req: IncomingMessage, res: ServerResponse) => void): Server;
}
