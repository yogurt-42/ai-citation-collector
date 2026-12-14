(() => {
  "use strict";

  const UNWRAP_DOMAINS = ["doubao.com", "douyin.com", "iesdouyin.com", "snssdk.com", "toutiao.com"];
  const UNWRAP_KEYS = ["url", "target", "target_url", "redirect_url"];
  const TRACKING_PARAMS = new Set([
    "device_id", "device_platform", "enter_from", "enter_method", "fbclid", "from_user_id",
    "gclid", "log_from", "req_id", "scm", "share_app_id", "share_count", "share_did",
    "share_iid", "share_timestamp", "share_token", "social_share_id", "social_share_time",
    "spm", "timestamp", "tt_from", "tt_froms", "u_code", "upstream_biz", "use_new_style",
    "version_code", "version_name", "wider", "wxshare_count", "wxshare_time",
  ]);
  const NAMED_ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    colon: ":", sol: "/", bsol: "\\", quest: "?", num: "#", percnt: "%", plus: "+", equals: "=",
    lpar: "(", rpar: ")", lbrack: "[", rbrack: "]", lcub: "{", rcub: "}",
    excl: "!", semi: ";", comma: ",", period: ".",
    ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
    copy: "©", reg: "®", trade: "™",
  };
  const PAIRED_WRAPPERS = new Map([
    ['"', '"'], ["'", "'"], ["`", "`"], ["<", ">"], ["(", ")"], ["[", "]"], ["{", "}"],
    ["“", "”"], ["‘", "’"], ["（", "）"], ["【", "】"], ["「", "」"], ["『", "』"],
  ]);
  const SHORT_LINK_TIMEOUT = 10000;
  const FAILURE_BACKOFF = 300000;
  const failures = new Map();
  const pending = new Map();

  function decodeEntities(value) {
    return String(value).replace(/&(#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]+);?/gi, (whole, entity) => {
      const lower = entity.toLowerCase();
      if (lower[0] !== "#") return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]
        : whole;
      const hexadecimal = lower.startsWith("#x");
      const digits = entity.slice(hexadecimal ? 2 : 1);
      const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10FFFF || codePoint >= 0xD800 && codePoint <= 0xDFFF) {
        return "�";
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return whole;
      }
    });
  }

  function clean(value) {
    let text = String(value == null ? "" : value)
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
    for (let round = 0; round < 3; round += 1) {
      const decoded = decodeEntities(text);
      if (decoded === text) break;
      text = decoded;
    }
    text = text.trim();
    let changed = true;
    while (text && changed) {
      changed = false;
      const before = text;
      text = text.replace(/^[\s,;，。；、！？!?]+/, "").replace(/[\s,;，。；、！？!?]+$/, "").trim();
      if (text.length >= 2 && PAIRED_WRAPPERS.get(text[0]) === text[text.length - 1]) {
        text = text.slice(1, -1).trim();
      }
      if (text !== before) changed = true;
    }
    return text;
  }

  function parseAbsolute(value) {
    const text = clean(value);
    if (!/^https?:\/\//i.test(text)) return null;
    try {
      const url = new URL(text);
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return null;
      return url;
    } catch {
      return null;
    }
  }

  function hostMatches(host, domain) {
    return host === domain || host.endsWith(`.${domain}`);
  }

  function canUnwrap(host) {
    return UNWRAP_DOMAINS.some((domain) => hostMatches(host, domain));
  }

  function unwrapTarget(url) {
    const entries = [...url.searchParams.entries()];
    for (const wanted of UNWRAP_KEYS) {
      const entry = entries.find(([key, value]) => key.toLowerCase() === wanted && clean(value));
      if (entry) return parseAbsolute(entry[1]);
    }
    return null;
  }

  function canonicalDouyin(url) {
    const host = url.hostname.toLowerCase();
    if (!hostMatches(host, "douyin.com") && !hostMatches(host, "iesdouyin.com")) return "";
    const match = url.pathname.match(/^\/(?:share\/)?(?:note|video)\/(\d+)(?:\/|$)/i);
    return match ? `https://iesdouyin.com/share/video/${match[1]}` : "";
  }

  function canonicalize(url) {
    const douyin = canonicalDouyin(url);
    if (douyin) return douyin;
    url.protocol = "https:";
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    if (url.port === "443") url.port = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    const params = [...url.searchParams.entries()]
      .filter(([key]) => {
        const lower = key.toLowerCase();
        return !lower.startsWith("utm_") && !TRACKING_PARAMS.has(lower);
      })
      .sort((left, right) => {
        if (left[0] < right[0]) return -1;
        if (left[0] > right[0]) return 1;
        if (left[1] < right[1]) return -1;
        if (left[1] > right[1]) return 1;
        return 0;
      });
    const query = new URLSearchParams();
    for (const [key, value] of params) query.append(key, value);
    url.search = query.toString();
    return url.href;
  }

  function normalize(value) {
    let url = parseAbsolute(value);
    if (!url) return "";
    const seen = new Set([url.href]);
    for (let depth = 0; depth < 5 && canUnwrap(url.hostname.toLowerCase()); depth += 1) {
      const target = unwrapTarget(url);
      if (!target || seen.has(target.href)) break;
      url = target;
      seen.add(url.href);
    }
    return canonicalize(url);
  }

  function shortLink(value) {
    const normalized = normalize(value);
    if (!normalized) return "";
    try {
      return new URL(normalized).hostname.toLowerCase() === "v.douyin.com" ? normalized : "";
    } catch {
      return "";
    }
  }

  function decodeEscaped(value) {
    return String(value || "")
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\\//g, "/");
  }

  function usableTarget(candidate, originalShort) {
    const parsed = parseAbsolute(candidate);
    if (!parsed || !canonicalDouyin(parsed)) return "";
    const normalized = normalize(parsed);
    if (!normalized || normalized === originalShort || shortLink(normalized)) return "";
    return normalized;
  }

  function extractHtmlTarget(html, originalShort) {
    const decoded = decodeEscaped(decodeEntities(String(html || "")));
    const candidates = [];
    const refreshPattern = /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?refresh["']?[^>]*>/gi;
    for (const match of decoded.matchAll(refreshPattern)) {
      const content = match[0].match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const target = content && (content[1] || content[2] || content[3] || "").match(/(?:^|;)\s*url\s*=\s*([^;]+)/i);
      if (target) candidates.push(target[1]);
    }
    const attributePattern = /<(?:meta|link)\b[^>]*(?:property|rel)\s*=\s*["']?(?:og:url|canonical)["']?[^>]*>/gi;
    for (const match of decoded.matchAll(attributePattern)) {
      const target = match[0].match(/\b(?:content|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if (target) candidates.push(target[1] || target[2] || target[3]);
    }
    for (const match of decoded.matchAll(/https?:\/\/[^\s"'<>]+/gi)) candidates.push(match[0]);
    for (const match of decoded.matchAll(/\/(?:share\/)?(?:note|video)\/\d+(?:[/?][^\s"'<>]*)?/gi)) {
      candidates.push(`https://iesdouyin.com${match[0]}`);
    }
    for (const candidate of candidates) {
      const normalized = usableTarget(candidate, originalShort);
      if (normalized) return normalized;
    }
    return "";
  }

  async function requestShortLink(url) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SHORT_LINK_TIMEOUT);
      try {
        const response = await fetch(url, {
          method: "GET",
          redirect: "follow",
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "text/html,application/xhtml+xml" },
        });
        if (response.ok === false) throw new Error(`HTTP ${response.status}`);
        const html = typeof response.text === "function" ? await response.text() : "";
        const redirected = usableTarget(response.url || "", url);
        if (redirected) return redirected;
        const extracted = extractHtmlTarget(html, url);
        if (extracted) return extracted;
        throw new Error("重定向和 HTML 中均未找到目标链接");
      } catch (error) {
        lastError = error?.name === "AbortError" ? new Error("请求超过 10 秒") : error;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error("短链解析失败");
  }

  function result(url, values = {}) {
    return {
      url,
      normalizedUrl: url,
      originalUrl: clean(values.originalUrl || url),
      shortLink: Boolean(values.shortLink),
      resolved: Boolean(values.resolved),
      cached: Boolean(values.cached),
      warning: values.warning || "",
    };
  }

  async function normalizeAsync(value) {
    const normalized = normalize(value);
    const short = shortLink(normalized);
    if (!short) return result(normalized, { originalUrl: value });
    const cached = await globalThis.CitationStore?.getUrlResolution(short).catch(() => null);
    if (cached?.url) {
      const cachedUrl = normalize(cached.url) || cached.url;
      return result(cachedUrl, { originalUrl: value, shortLink: true, resolved: true, cached: true });
    }
    const failure = failures.get(short);
    if (failure && Date.now() - failure.at < FAILURE_BACKOFF) {
      return result(short, {
        originalUrl: value,
        shortLink: true,
        warning: `抖音短链解析处于 300 秒失败退避期，已保留短链 ${short}：${failure.message}`,
      });
    }
    if (pending.has(short)) return pending.get(short);
    const operation = (async () => {
      try {
        const resolved = await requestShortLink(short);
        await globalThis.CitationStore?.cacheUrlResolution(short, resolved).catch(() => {});
        failures.delete(short);
        return result(resolved, { originalUrl: value, shortLink: true, resolved: true });
      } catch (error) {
        const message = error?.message || String(error);
        failures.set(short, { at: Date.now(), message });
        return result(short, {
          originalUrl: value,
          shortLink: true,
          warning: `抖音短链解析失败，已保留短链 ${short}：${message}`,
        });
      } finally {
        pending.delete(short);
      }
    })();
    pending.set(short, operation);
    return operation;
  }

  globalThis.CitationUrls = Object.freeze({
    TRACKING_PARAMS,
    clean,
    normalize,
    normalizeAsync,
    resolve: normalizeAsync,
    isShortLink: (value) => Boolean(shortLink(value)),
    extractHtmlTarget,
  });
})();
