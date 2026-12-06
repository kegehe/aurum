import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  PreviewCompileResult,
  PreviewFile,
  PreviewManifest,
  PreviewState,
  PreviewViewport,
} from '@aurum/design-preview';

@Injectable()
export class PreviewRendererClient {
  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string | null {
    return this.config.get<string>('DESIGN_RENDERER_URL')?.replace(/\/$/, '') || null;
  }

  private get key(): string {
    return this.config.get<string>('DESIGN_RENDERER_KEY') || '';
  }

  get enabled(): boolean {
    return !!this.baseUrl;
  }

  async compile(manifest: PreviewManifest, files: PreviewFile[]): Promise<PreviewCompileResult> {
    const response = await this.request('/internal/compile', { manifest, files }, 25_000);
    return (await response.json()) as PreviewCompileResult;
  }

  async screenshot(html: string, viewport: PreviewViewport, state: PreviewState): Promise<Buffer> {
    const response = await this.request('/internal/screenshot', { html, viewport, state }, 30_000);
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * 一次请求截多张夹具图，浏览器只在渲染进程里启动一次。
   * 返回顺序与 shots 相同，并带上该浏览器的版本号。
   */
  async screenshotBatch(
    shots: Array<{ html: string; viewport: PreviewViewport }>,
  ): Promise<{ browserVersion: string; images: Buffer[] }> {
    const documents: string[] = [];
    const indexOf = new Map<string, number>();
    const refs = shots.map((shot) => {
      let document = indexOf.get(shot.html);
      if (document === undefined) {
        document = documents.length;
        indexOf.set(shot.html, document);
        documents.push(shot.html);
      }
      return { document, viewport: shot.viewport };
    });
    const response = await this.request(
      '/internal/screenshots',
      { documents, shots: refs },
      120_000,
    );
    const body = (await response.json()) as { browserVersion?: unknown; images?: unknown };
    if (typeof body.browserVersion !== 'string' || !body.browserVersion) {
      throw new ServiceUnavailableException('Design renderer 没有返回浏览器版本');
    }
    if (!Array.isArray(body.images) || body.images.length !== shots.length) {
      throw new ServiceUnavailableException('Design renderer 返回的截图数量不正确');
    }
    const images = body.images.map((item) => {
      if (typeof item !== 'string' || !item) {
        throw new ServiceUnavailableException('Design renderer 返回的截图不是 base64');
      }
      const image = Buffer.from(item, 'base64');
      if (image.length < 8 || image[0] !== 0x89 || image.toString('ascii', 1, 4) !== 'PNG') {
        throw new ServiceUnavailableException('Design renderer 返回的内容不是 PNG');
      }
      return image;
    });
    return { browserVersion: body.browserVersion, images };
  }

  private async request(path: string, body: unknown, timeoutMs: number): Promise<Response> {
    const baseUrl = this.baseUrl;
    if (!baseUrl) {
      throw new ServiceUnavailableException('Design renderer 未配置');
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.key ? { 'x-design-renderer-key': this.key } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error) => {
      throw new ServiceUnavailableException(
        `Design renderer 不可用：${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new ServiceUnavailableException(
        `Design renderer 返回 ${response.status}：${text.slice(0, 500)}`,
      );
    }
    return response;
  }
}
