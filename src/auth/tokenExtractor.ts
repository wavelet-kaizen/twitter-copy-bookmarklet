import { TwitterTokens } from '../types';

type WebpackModuleMap = Record<string, unknown>;
type WebpackChunkId = string | number;
type WebpackChunkEntry = [WebpackChunkId[], WebpackModuleMap];

declare global {
  interface Window {
    webpackChunk_twitter_responsive_web?: unknown[];
  }
}

const bearerPattern = /["'`](Bearer A{6,}[a-zA-Z0-9%+_./=~-]+)["'`]/;
const startupPattern = /^https:\/\/abs\.twimg\.com\/x-web\/x-web\/assets\/startup-\w+\.js$/;
const entryPattern = /https:\/\/abs\.twimg\.com\/x-web\/x-web\/entry-client-[\w-]+\.js/;

export class TokenExtractor {
  /**
   * CookieからTwitterの認証トークンを取得
   */
  static extractTokensFromCookies(documentRef: Document = document): Partial<TwitterTokens> {
    const tokens: Partial<TwitterTokens> = {};
    
    const csrfToken = this.getTokenFromCookie('ct0', documentRef);
    const guestToken = this.getTokenFromCookie('gt', documentRef);
    const twitterId = this.getTokenFromCookie('twid', documentRef);
    
    if (csrfToken) tokens.csrfToken = csrfToken;
    if (guestToken) tokens.guestToken = guestToken;
    if (twitterId) tokens.twitterId = twitterId;
    
    return tokens;
  }

  /**
   * TwitterのJavaScriptバンドルからBearerトークンを抽出
   */
  static extractBearerToken(pageWindow: Window = window): string {
    return this.getModuleParameter(undefined, 'Bearer A', bearerPattern, pageWindow);
  }

  static async resolveBearerToken(pageWindow: Window, documentRef: Document): Promise<string> {
    const existing = this.extractBearerToken(pageWindow);
    if (existing) return existing;

    // x-web は ES モジュールとして startup を読み込む。
    const resources = pageWindow.performance?.getEntriesByType?.('resource').map(item => item.name) ?? [];
    const scripts = Array.from(documentRef.scripts, script => script.src || script.textContent || '');
    const sources = [...resources, ...scripts];
    let startup = sources.find(url => startupPattern.test(url));
    if (!startup) {
      // Resource Timing に記録が残っていない場合は起動スクリプトの import をたどる。
      const entry = sources.map(source => source.match(entryPattern)?.[0]).find(Boolean);
      if (!entry) return '';
      const source = await this.readScript(entry);
      const path = source.match(/["'](\.\/assets\/startup-\w+\.js)["']/)?.[1];
      if (!path) return '';
      startup = new URL(path, entry).href;
    }
    const source = await this.readScript(startup);
    return source.match(bearerPattern)?.[1] ?? '';
  }

  private static async readScript(url: string): Promise<string> {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error(`X script request failed (${response.status})`);
    return response.text();
  }

  /**
   * 絵文字の正規表現パターンを抽出
   */
  static extractEmojiRegexp(pageWindow: Window = window): RegExp {
    try {
      const modulePattern = /\/(\(\?:\\ud83d[^/]+)\/g/;
      const pattern = this.getModuleParameter(
        'vendor',
        'ud83d',
        modulePattern,
        pageWindow
      );
      return new RegExp(pattern || '', 'g');
    } catch (error) {
      console.error('Emoji regexp extraction failed:', error);
      return /(?:)/g;
    }
  }

  /**
   * 現在のツイートIDをURLから抽出
   */
  static extractTweetId(url: Location = location): string | null {
    // X(Twitter) では `/username/status/` の他に `/i/web/status/` のように複数階層を挟むケースがある
    // ため、パスのどこに現れても `status/<数字>` を検出できるようにしておく。
    const match = url.pathname.match(/status\/(\d+)/);
    return match?.[1] || null;
  }

  /**
   * スクリプトURLの取得
   */
  static getScriptURL(scriptPattern: string, documentRef: Document = document): string {
    const regex = new RegExp(`${scriptPattern}\\.[\\w-]*\\.js`);
    const scripts = Array.from(documentRef.querySelectorAll<HTMLScriptElement>('script'));
    const targetScript = scripts.find(script => regex.test(script.src));
    return targetScript?.src || '';
  }

  private static getTokenFromCookie(name: string, documentRef: Document): string | undefined {
    const match = documentRef.cookie.match(new RegExp(`${name}=([^;]*);?`));
    return match?.[1];
  }

  private static getModuleParameter(
    moduleName: string | undefined,
    key: string | RegExp,
    parameter: RegExp,
    pageWindow: Window
  ): string {
    try {
      const candidateModules = this.getCandidateModules(moduleName, pageWindow);

      for (const [, moduleMap] of candidateModules) {
        for (const value of Object.values(moduleMap)) {
          const content = String(value ?? '');
          if (key instanceof RegExp ? !key.test(content) : !content.includes(key)) continue;
          const match = content.match(parameter);
          if (match?.[1]) return match[1];
        }
      }

      return '';
    } catch (error) {
      console.error('Module parameter extraction failed:', error);
      return '';
    }
  }

  private static getCandidateModules(moduleName: string | undefined, pageWindow: Window): WebpackChunkEntry[] {
    const rawChunks = pageWindow.webpackChunk_twitter_responsive_web as unknown[] | undefined;

    return (rawChunks ?? []).filter((chunk): chunk is WebpackChunkEntry => {
      if (!Array.isArray(chunk) || chunk.length < 2) {
        return false;
      }

      const [rawIds, moduleMap] = chunk as [unknown, unknown];
      if (!Array.isArray(rawIds) || typeof moduleMap !== 'object' || moduleMap === null) {
        return false;
      }

      if (!moduleName) {
        return true;
      }

      const moduleIds = rawIds.filter((id): id is string => typeof id === 'string');
      return moduleIds.some(id => id.startsWith(moduleName));
    });
  }

  /**
   * AudioSpace用のQueryIdを抽出
   */
  static extractAudioSpaceQueryId(pageWindow: Window = window): string {
    const direct = this.getModuleParameter(
      'modules.audio',
      /AudioSpaceById/,
      /queryId:"([^"]+)"/,
      pageWindow
    );
    if (direct) {
      return direct;
    }

    try {
      const rawChunks = pageWindow.webpackChunk_twitter_responsive_web as unknown[] | undefined;
      for (const chunk of rawChunks ?? []) {
        if (!Array.isArray(chunk) || chunk.length < 2) {
          continue;
        }
        const moduleMap = chunk[1];
        if (typeof moduleMap !== 'object' || moduleMap === null) {
          continue;
        }

        for (const exportValue of Object.values(moduleMap)) {
          const content = String(exportValue ?? '');
          if (!content.includes('AudioSpaceById')) {
            continue;
          }
          const matched = content.match(/queryId:"([^"]+)"/);
          if (matched?.[1]) {
            return matched[1];
          }
        }
      }
    } catch (error) {
      console.error('AudioSpace queryId extraction failed:', error);
    }

    return '';
  }
}
