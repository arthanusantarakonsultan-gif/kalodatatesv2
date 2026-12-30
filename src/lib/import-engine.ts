import type {
  ColumnMappingEntry,
  ContentItem,
  ImportPreviewResult,
  ImportRowIssue,
  ImportSection,
  KeywordItem,
  ProductItem,
} from '../types';
import { formatDuration } from './format';

/**
 * Universal Smart Bulk Import Engine.
 * Accepts ANY JSON structure (flat array, single object, nested API wrappers like
 * { data: { items: [...] } }, TikTok/Apify/Kalodata/EchoTik nested objects, NDJSON/JSONL,
 * markdown-fenced JSON, trailing commas), plus CSV and TSV with Indonesian & English aliases.
 */

const FIELD_ALIASES: Record<ImportSection, Record<string, string[]>> = {
  content: {
    id: ['id', 'kode', 'video_id', 'content_id', 'aweme_id', 'item_id', 'vid'],
    title: [
      'title',
      'judul',
      'caption',
      'hook',
      'deskripsi',
      'desc',
      'video_title',
      'text',
      'content',
      'video_desc',
    ],
    productName: [
      'productname',
      'product_name',
      'produk',
      'nama_produk',
      'product',
      'product_title',
      'goods_name',
      'item_name',
    ],
    creator: [
      'creator',
      'kreator',
      'author',
      'nama_kreator',
      'creator_name',
      'creatorname',
      'author_nickname',
      'author_name',
      'nickname',
    ],
    handle: [
      'handle',
      'username',
      'creator_handle',
      'akun',
      'author_uniqueid',
      'author_unique_id',
      'uniqueid',
      'unique_id',
      'creator_username',
    ],
    cat: ['cat', 'category', 'kategori', 'product_category', 'main_category', 'niche'],
    subcat: ['subcat', 'subcategory', 'sub_kategori', 'subkategori', 'product_subcategory'],
    country: ['country', 'negara', 'region', 'country_code'],
    priceIdr: [
      'priceidr',
      'price',
      'harga',
      'price_idr',
      'harga_idr',
      'product_priceidr',
      'product_price_idr',
      'product_price',
      'price_value',
    ],
    sold: [
      'sold',
      'terjual',
      'sales',
      'total_sales',
      'units_sold',
      'penjualan',
      'sold_count',
      'product_totalsold',
      'total_sold',
      'order_count',
    ],
    gmvIdr: ['gmv', 'gmv_idr', 'gmv_id', 'omzet', 'revenue', 'total_gmv'],
    productId: ['product_id', 'productid', 'goods_id', 'sku_id'],
    views: [
      'views',
      'tayangan',
      'view_count',
      'playcount',
      'play_count',
      'stats_playcount',
      'statistics_play_count',
      'video_views',
    ],
    likes: [
      'likes',
      'suka',
      'like_count',
      'diggcount',
      'digg_count',
      'stats_diggcount',
      'statistics_digg_count',
    ],
    comments: [
      'comments',
      'komentar',
      'comment_count',
      'commentcount',
      'stats_commentcount',
      'statistics_comment_count',
    ],
    shares: [
      'shares',
      'bagikan',
      'share_count',
      'sharecount',
      'stats_sharecount',
      'statistics_share_count',
    ],
    durationSec: [
      'durationsec',
      'duration_seconds',
      'duration_sec',
      'durasi',
      'duration',
      'video_duration',
      'video_duration_sec',
    ],
    publishedAt: [
      'publishedat',
      'published_at',
      'tanggal',
      'date',
      'posted_at',
      'created_at',
      'createtime',
      'create_time',
    ],
    thumb: [
      'thumb',
      'thumbnail',
      'thumbnailurl',
      'thumbnail_url',
      'image',
      'gambar',
      'cover',
      'cover_url',
      'video_cover',
      'video_cover_url',
      'product_imageurl',
      'image_url',
    ],
    videoUrl: [
      'videourl',
      'video_url',
      'tiktok_url',
      'link_video',
      'url',
      'web_video_url',
      'share_url',
      'video_playaddr',
    ],
    shopUrl: ['shopurl', 'shop_url', 'tiktok_shop_url', 'link_produk', 'product_url'],
    badge: ['badge', 'label', 'status_tag', 'tag'],
  },
  products: {
    id: ['id', 'product_id', 'kode', 'sku', 'item_id', 'goods_id'],
    name: [
      'name',
      'nama',
      'nama_produk',
      'product_name',
      'productname',
      'title',
      'judul',
      'goods_name',
      'item_name',
    ],
    shop: [
      'shop',
      'toko',
      'nama_toko',
      'shop_name',
      'seller',
      'seller_name',
      'merchant',
      'merchant_name',
      'store_name',
    ],
    cat: ['cat', 'category', 'kategori', 'main_category', 'product_category'],
    subcat: ['subcat', 'subcategory', 'sub_kategori', 'subkategori', 'product_subcategory'],
    country: ['country', 'negara', 'region'],
    priceIdr: [
      'priceidr',
      'price',
      'harga',
      'harga_idr',
      'harga_produk',
      'harga_produk_idr',
      'price_idr',
      'product_price',
      'product_price_idr',
      'price_value',
      'price_amount',
      'sale_price',
      'original_price',
    ],
    commPct: [
      'commpct',
      'commission',
      'komisi',
      'comm_pct',
      'komisi_persen',
      'commission_rate',
      'commission_pct',
      'comm_rate',
      'affiliate_commission',
    ],
    sold7d: [
      'sold7d',
      'sold',
      'sales',
      'terjual',
      'penjualan',
      'total_sales',
      'total_sold',
      'total_terjual',
      'sales_7d',
      'terjual_7h',
      'sold_7d',
      'sales_count',
      'sold_count',
      'unit_sold',
      'units_sold',
    ],
    gmvIdr: ['gmv', 'gmv_idr', 'gmv_id', 'omzet', 'revenue', 'total_gmv', 'gmv_value'],
    likes: ['likes', 'suka', 'favorit', 'like_count', 'wishlist'],
    publishedAt: ['publishedat', 'published_at', 'tanggal', 'date', 'created_at', 'updated_at'],
    thumb: [
      'thumb',
      'thumbnail',
      'thumbnail_url',
      'image',
      'gambar',
      'image_url',
      'main_image',
      'cover_url',
      'images_0',
    ],
    shopUrl: [
      'shopurl',
      'shop_url',
      'url',
      'tiktok_shop_url',
      'link_produk',
      'link',
      'product_url',
      'detail_url',
    ],
    badge: ['badge', 'label', 'tag'],
  },
  keywords: {
    id: ['id', 'kode', 'kw_id'],
    kw: ['kw', 'keyword', 'kata_kunci', 'query', 'term', 'search_term', 'title', 'name'],
    cat: ['cat', 'category', 'kategori', 'niche'],
    subcat: ['subcat', 'subcategory', 'sub_kategori', 'subkategori'],
    vol: [
      'vol',
      'volume',
      'search_volume',
      'estimated_volume',
      'est_volume',
      'monthly_volume',
      'pencarian',
    ],
    sales: ['sales', 'penjualan', 'orders', 'terjual', 'order_count', 'sales_volume'],
    growth: ['growth', 'pertumbuhan', 'trend', 'kenaikan', 'growth_rate', 'trend_pct'],
    comp: ['comp', 'competition', 'kompetisi', 'persaingan', 'competition_level', 'difficulty'],
    peak: ['peak', 'puncak', 'peak_month', 'peak_time'],
    windowLabel: ['windowlabel', 'window', 'periode', 'period', 'timeframe'],
    publishedAt: ['publishedat', 'published_at', 'tanggal', 'date', 'created_at'],
    thumb: ['thumb', 'thumbnail', 'image', 'gambar', 'image_url'],
    related: ['related', 'terkait', 'related_keywords', 'tags', 'suggestions'],
  },
};

function normalizeHeader(header: string): string {
  return header
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function parseIndonesianNumber(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().toLowerCase();
  if (!s) return fallback;

  const multMatch = s.match(/(-?[\d.,]+)\s*(jt|juta|m|miliar|rb|ribu|k|t)?/i);
  if (!multMatch) return fallback;

  let numStr = multMatch[1].replace(/\s+/g, '');
  const unit = (multMatch[2] || '').toLowerCase();

  if (unit) {
    numStr = numStr.replace(/\./g, '').replace(',', '.');
    const base = parseFloat(numStr);
    if (!Number.isFinite(base)) return fallback;
    if (unit === 'rb' || unit === 'ribu' || unit === 'k') return Math.round(base * 1_000);
    if (unit === 'jt' || unit === 'juta') return Math.round(base * 1_000_000);
    if (unit === 'm' || unit === 'miliar') return Math.round(base * 1_000_000_000);
    if (unit === 't') return Math.round(base * 1_000_000_000_000);
    return base;
  }

  // Handle Rp49.500 or 49,5
  const cleaned = numStr.replace(/[^\d.,-]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(/\./g, '').replace(',', '.'));
  }
  const normalized = cleaned.replace(/,/g, '.');
  const parsed = parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function parseDelimitedText(raw: string, delimiter: ',' | '\t'): Array<Record<string, unknown>> {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = splitLine(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      if (h) obj[h] = cols[i] ?? '';
    });
    return obj;
  });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function stripJsonDecorators(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trim();
  const fenceMatch = s.match(/^```(?:json|jsonl|ndjson)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    s = fenceMatch[1].trim();
  }
  return s;
}

function tryParseJsonFlexible(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    // Retry after stripping trailing commas before } or ]
    const withoutTrailingCommas = text.replace(/,\s*([\]}])/g, '$1');
    if (withoutTrailingCommas !== text) {
      try {
        return { ok: true, value: JSON.parse(withoutTrailingCommas) };
      } catch {
        // fall through
      }
    }
    return { ok: false, error: err instanceof Error ? err.message : 'parse error' };
  }
}

const PRIORITY_ARRAY_KEYS = [
  'items',
  'data',
  'list',
  'records',
  'rows',
  'results',
  'videos',
  'aweme_list',
  'products',
  'keywords',
  'content',
];

function findBestObjectArray(value: unknown, depth = 0): Array<Record<string, unknown>> | null {
  if (depth > 5) return null;
  if (Array.isArray(value)) {
    const objs = value.filter(isPlainObject);
    if (objs.length > 0) return objs;
    for (const entry of value) {
      const nested = findBestObjectArray(entry, depth + 1);
      if (nested && nested.length > 0) return nested;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;

  // Check priority keys first
  for (const key of PRIORITY_ARRAY_KEYS) {
    if (key in value) {
      const candidate = findBestObjectArray(value[key], depth + 1);
      if (candidate && candidate.length > 0) return candidate;
    }
  }

  // Otherwise pick the largest object array among all keys
  let best: Array<Record<string, unknown>> | null = null;
  for (const v of Object.values(value)) {
    const candidate = findBestObjectArray(v, depth + 1);
    if (candidate && (!best || candidate.length > best.length)) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Flattens nested objects (e.g. author.uniqueId, stats.playCount, product.priceIdr)
 * so any nested scraper/API JSON maps seamlessly to flat fields.
 */
export function flattenRowObject(
  row: Record<string, unknown>,
  prefix = '',
  depth = 0,
  out: Record<string, unknown> = {}
): Record<string, unknown> {
  for (const [key, val] of Object.entries(row)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (val === null || val === undefined) continue;

    if (Array.isArray(val)) {
      if (!(fullKey in out)) out[fullKey] = val;
      if (val.length > 0 && typeof val[0] === 'string' && !(`${fullKey}_0` in out)) {
        out[`${fullKey}_0`] = val[0];
      }
      continue;
    }

    if (isPlainObject(val) && depth < 4) {
      flattenRowObject(val, fullKey, depth + 1, out);
      continue;
    }

    if (!(fullKey in out)) {
      out[fullKey] = val;
    }
  }
  return out;
}

export function detectAndParseRawInput(raw: string): {
  ok: boolean;
  format: 'json' | 'csv' | 'tsv';
  rows: Array<Record<string, unknown>>;
  error?: string;
} {
  const trimmed = stripJsonDecorators(raw);
  if (!trimmed) {
    return { ok: false, format: 'json', rows: [], error: 'Input data masih kosong.' };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const single = tryParseJsonFlexible(trimmed);
    if (single.ok) {
      const extracted = findBestObjectArray(single.value);
      const rawRows = extracted ?? (isPlainObject(single.value) ? [single.value] : []);
      return {
        ok: true,
        format: 'json',
        rows: rawRows.map((r) => flattenRowObject(r)),
      };
    }

    // Try NDJSON / JSON Lines (one JSON object per line)
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 1 && lines.every((l) => l.startsWith('{') || l.startsWith('['))) {
      const ndRows: Array<Record<string, unknown>> = [];
      let allValid = true;
      for (const line of lines) {
        const parsedLine = tryParseJsonFlexible(line);
        if (!parsedLine.ok) {
          allValid = false;
          break;
        }
        if (isPlainObject(parsedLine.value)) {
          ndRows.push(flattenRowObject(parsedLine.value));
        } else if (Array.isArray(parsedLine.value)) {
          for (const item of parsedLine.value) {
            if (isPlainObject(item)) ndRows.push(flattenRowObject(item));
          }
        }
      }
      if (allValid && ndRows.length > 0) {
        return { ok: true, format: 'json', rows: ndRows };
      }
    }

    return {
      ok: false,
      format: 'json',
      rows: [],
      error: `Format JSON tidak valid: ${single.error}`,
    };
  }

  const firstLine = trimmed.split(/\r?\n/)[0] || '';
  const format: 'csv' | 'tsv' = firstLine.includes('\t') ? 'tsv' : 'csv';
  const rows = parseDelimitedText(trimmed, format === 'tsv' ? '\t' : ',');
  if (rows.length === 0) {
    return {
      ok: false,
      format,
      rows: [],
      error: 'Format tidak dikenali. Gunakan JSON (array, objek, nested API, atau NDJSON), CSV, atau TSV.',
    };
  }
  return { ok: true, format, rows };
}

export function analyzeRawImportInput(raw: string): {
  ok: boolean;
  format: 'json' | 'csv' | 'tsv';
  rowCount: number;
  suggestedSection: ImportSection;
  confidence: number;
  detectedFields: string[];
} {
  const parsed = detectAndParseRawInput(raw);
  if (!parsed.ok || parsed.rows.length === 0) {
    return {
      ok: false,
      format: parsed.format,
      rowCount: 0,
      suggestedSection: 'products',
      confidence: 0,
      detectedFields: [],
    };
  }

  const sections: ImportSection[] = ['content', 'products', 'keywords'];
  let bestSection: ImportSection = 'products';
  let bestScore = -1;
  let bestMapped: string[] = [];

  for (const sec of sections) {
    const { mappings } = buildColumnMappings(sec, parsed.rows);
    const matched = mappings.filter((m) => m.targetField !== null).map((m) => m.targetField!);
    const uniqueMatched = new Set(matched);
    let score = uniqueMatched.size;
    if (sec === 'content' && (uniqueMatched.has('views') || uniqueMatched.has('videoUrl') || uniqueMatched.has('handle') || (uniqueMatched.has('id') && uniqueMatched.has('productId')))) {
      score += 2;
    }
    if (sec === 'products' && (uniqueMatched.has('commPct') || uniqueMatched.has('sold7d') || uniqueMatched.has('shop'))) {
      score += 2;
    }
    if (sec === 'keywords' && (uniqueMatched.has('kw') || uniqueMatched.has('vol') || uniqueMatched.has('growth'))) {
      score += 3;
    }
    if (score > bestScore) {
      bestScore = score;
      bestSection = sec;
      bestMapped = Array.from(uniqueMatched);
    }
  }

  return {
    ok: true,
    format: parsed.format,
    rowCount: parsed.rows.length,
    suggestedSection: bestSection,
    confidence: Math.min(100, bestScore * 15),
    detectedFields: bestMapped,
  };
}

export function buildColumnMappings(
  section: ImportSection,
  rows: Array<Record<string, unknown>>
): { mappings: ColumnMappingEntry[]; headerToField: Record<string, string> } {
  const headers = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const aliasMap = FIELD_ALIASES[section];
  const mappings: ColumnMappingEntry[] = [];
  const headerToField: Record<string, string> = {};

  for (const h of headers) {
    const norm = normalizeHeader(h);
    const compactNorm = norm.replace(/_/g, '');
    let matched: { field: string; confidence: 'exact' | 'alias' } | null = null;
    for (const [field, aliases] of Object.entries(aliasMap)) {
      const fieldNorm = normalizeHeader(field);
      if (field.toLowerCase() === norm || fieldNorm === norm || field.toLowerCase() === compactNorm) {
        matched = { field, confidence: 'exact' };
        break;
      }
      if (
        aliases.includes(norm) ||
        aliases.includes(compactNorm) ||
        aliases.some((a) => a.replace(/_/g, '') === compactNorm)
      ) {
        matched = { field, confidence: 'alias' };
        break;
      }
    }
    if (matched) {
      headerToField[h] = matched.field;
      mappings.push({ sourceHeader: h, targetField: matched.field, confidence: matched.confidence });
    } else {
      mappings.push({ sourceHeader: h, targetField: null, confidence: 'unmapped' });
    }
  }

  return { mappings, headerToField };
}

function safeUrl(value: unknown, fallback: string): string {
  const s = String(value ?? '').trim();
  if (!s) return fallback;
  if (s.startsWith('/') || s.startsWith('https://') || s.startsWith('http://')) return s;
  return fallback;
}

function safeDate(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : 0;
    if (ms > 0) return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(value ?? '').trim();
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const ms = n > 1e12 ? n : n * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return '2026-12-29';
}

export function normalizeAndValidateImport<T = ContentItem | ProductItem | KeywordItem>(
  section: ImportSection,
  raw: string,
  existingIds: Set<string>,
  defaultThumb = '',
  allowMissingTitleForEnrich = false
): { ok: boolean; error?: string; preview?: ImportPreviewResult<T>; records: T[] } {
  const parsed = detectAndParseRawInput(raw);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, records: [] };
  }

  const { mappings, headerToField } = buildColumnMappings(section, parsed.rows);
  const issues: ImportRowIssue[] = [];
  const records: T[] = [];
  let duplicateCount = 0;

  parsed.rows.forEach((rawRow, idx) => {
    const mapped: Record<string, unknown> = {};
    for (const [src, val] of Object.entries(rawRow)) {
      const target = headerToField[src];
      if (target && (mapped[target] === undefined || mapped[target] === '')) {
        mapped[target] = val;
      }
    }

    if (section === 'content') {
      const rawVideoUrl = String(mapped.videoUrl ?? '').trim();
      const rawId = String(mapped.id ?? '').trim();
      const isNumericVideoId = /^[1-9][0-9]{9,23}$/.test(rawId);
      let title = String(mapped.title ?? '').trim();
      if (!title) {
        if (allowMissingTitleForEnrich && (rawVideoUrl || isNumericVideoId)) {
          title = isNumericVideoId
            ? `Video TikTok #${rawId.slice(-6)} (Auto-Render)`
            : 'Video TikTok (Auto-Render)';
        } else {
          issues.push({ rowIndex: idx + 1, field: 'title', severity: 'error', message: 'Judul/caption video wajib diisi.' });
          return;
        }
      }
      const id = rawId || `vid_imp_${Date.now()}_${idx + 1}`;
      if (existingIds.has(id)) {
        duplicateCount++;
        issues.push({ rowIndex: idx + 1, field: 'id', severity: 'warning', message: `ID "${id}" sudah ada (akan diperbarui).` });
      }
      const sold = Math.max(0, Math.round(parseIndonesianNumber(mapped.sold, 0)));
      const rawGmv = parseIndonesianNumber(mapped.gmvIdr, -1);
      const rawPrice = parseIndonesianNumber(mapped.priceIdr, -1);
      const priceIdr =
        rawPrice >= 0
          ? Math.round(rawPrice)
          : rawGmv > 0 && sold > 0
          ? Math.round(rawGmv / sold)
          : 49000;
      const views = Math.max(0, Math.round(parseIndonesianNumber(mapped.views, 15000)));
      const likes = Math.max(0, Math.round(parseIndonesianNumber(mapped.likes, Math.round(views * 0.05))));
      const comments = Math.max(0, Math.round(parseIndonesianNumber(mapped.comments, Math.round(likes * 0.08))));
      const shares = Math.max(0, Math.round(parseIndonesianNumber(mapped.shares, Math.round(likes * 0.12))));
      const durationSec = Math.max(5, Math.round(parseIndonesianNumber(mapped.durationSec, 32)));
      const eng = views > 0 ? Number((((likes + comments + shares) / views) * 100).toFixed(1)) : 0;
      const handleRaw = String(mapped.handle ?? '').trim() || '@kreator_id';
      const handle = handleRaw.startsWith('@') ? handleRaw : `@${handleRaw}`;
      const productId = String(mapped.productId ?? '').trim();
      const defaultShopUrl = productId
        ? `https://shop-id.tokopedia.com/pdp/${productId}`
        : 'https://shop-id.tokopedia.com';
      const defaultVideoUrl = isNumericVideoId
        ? `https://www.tiktok.com/@_/video/${rawId}`
        : `https://www.tiktok.com/${handle}`;
      const fallbackProductName = productId
        ? `Produk TikTok #${productId.slice(-6)}`
        : title.slice(0, 48);

      const item: ContentItem = {
        id,
        title,
        productName: String(mapped.productName ?? fallbackProductName).trim(),
        creator: String(mapped.creator ?? handle.replace('@', '')).trim(),
        handle,
        cat: String(mapped.cat ?? 'Lainnya').trim(),
        subcat: String(mapped.subcat ?? 'Umum').trim(),
        country: String(mapped.country ?? 'Indonesia').trim(),
        priceIdr,
        sold,
        views,
        likes,
        comments,
        shares,
        durationSec,
        durationLabel: formatDuration(durationSec),
        publishedAt: safeDate(mapped.publishedAt),
        thumb: safeUrl(mapped.thumb, defaultThumb),
        videoUrl: safeUrl(mapped.videoUrl, defaultVideoUrl),
        shopUrl: safeUrl(mapped.shopUrl, defaultShopUrl),
        engagementRate: eng,
        badge: mapped.badge ? String(mapped.badge).trim() : undefined,
      };
      records.push(item as unknown as T);
      return;
    }

    if (section === 'products') {
      const rawShopUrl = String(mapped.shopUrl ?? '').trim();
      const rawId = String(mapped.id ?? '').trim();
      let name = String(mapped.name ?? '').trim();
      if (!name) {
        if (allowMissingTitleForEnrich && (rawShopUrl || /^\d{10,24}$/.test(rawId))) {
          name = 'Produk TikTok Shop (Auto-Render)';
        } else {
          issues.push({ rowIndex: idx + 1, field: 'name', severity: 'error', message: 'Nama produk wajib diisi.' });
          return;
        }
      }
      const id = rawId || `prod_imp_${Date.now()}_${idx + 1}`;
      if (existingIds.has(id)) {
        duplicateCount++;
        issues.push({ rowIndex: idx + 1, field: 'id', severity: 'warning', message: `ID "${id}" sudah ada (akan diperbarui).` });
      }
      const priceIdr = Math.max(0, Math.round(parseIndonesianNumber(mapped.priceIdr, 45000)));
      const rawGmv = parseIndonesianNumber(mapped.gmvIdr, -1);
      const rawSold = parseIndonesianNumber(mapped.sold7d, -1);
      const sold7d =
        rawSold >= 0
          ? Math.round(rawSold)
          : rawGmv > 0 && priceIdr > 0
          ? Math.round(rawGmv / priceIdr)
          : 0;
      const commPct = Math.min(80, Math.max(0, parseIndonesianNumber(mapped.commPct, 10)));
      const gmvIdr = rawGmv >= 0 ? Math.round(rawGmv) : Math.max(0, Math.round(priceIdr * sold7d));

      const item: ProductItem = {
        id,
        name,
        shop: String(mapped.shop ?? 'Official Store ID').trim(),
        cat: String(mapped.cat ?? 'Lainnya').trim(),
        subcat: String(mapped.subcat ?? 'Umum').trim(),
        publishedAt: safeDate(mapped.publishedAt),
        country: String(mapped.country ?? 'Indonesia').trim(),
        priceIdr,
        commPct,
        sold7d,
        gmvIdr,
        likes: Math.max(0, Math.round(parseIndonesianNumber(mapped.likes, 120))),
        thumb: safeUrl(mapped.thumb, defaultThumb),
        shopUrl: rawShopUrl ? safeUrl(rawShopUrl, '') || undefined : undefined,
        badge: mapped.badge ? String(mapped.badge).trim() : undefined,
      };
      records.push(item as unknown as T);
      return;
    }

    // keywords
    const kw = String(mapped.kw ?? '').trim();
    if (!kw) {
      issues.push({ rowIndex: idx + 1, field: 'kw', severity: 'error', message: 'Kata kunci (kw) wajib diisi.' });
      return;
    }
    const id = String(mapped.id ?? '').trim() || `kw_imp_${Date.now()}_${idx + 1}`;
    if (existingIds.has(id)) {
      duplicateCount++;
      issues.push({ rowIndex: idx + 1, field: 'id', severity: 'warning', message: `ID "${id}" sudah ada (akan diperbarui).` });
    }
    const compRaw = String(mapped.comp ?? 'Medium').toLowerCase();
    const comp: KeywordItem['comp'] = compRaw.includes('low') || compRaw.includes('rendah')
      ? 'Low'
      : compRaw.includes('high') || compRaw.includes('tinggi')
      ? 'High'
      : 'Medium';
    const relatedRaw = mapped.related;
    const related = Array.isArray(relatedRaw)
      ? relatedRaw.map(String).filter(Boolean)
      : typeof relatedRaw === 'string' && relatedRaw.trim()
      ? relatedRaw.split(/[,;|]/).map((s) => s.trim()).filter(Boolean)
      : [kw];

    const item: KeywordItem = {
      id,
      kw,
      cat: String(mapped.cat ?? 'Lainnya').trim(),
      subcat: String(mapped.subcat ?? 'Umum').trim(),
      vol: Math.max(0, Math.round(parseIndonesianNumber(mapped.vol, 12000))),
      sales: Math.max(0, Math.round(parseIndonesianNumber(mapped.sales, 450))),
      growth: Number(parseIndonesianNumber(mapped.growth, 18.5).toFixed(1)),
      comp,
      publishedAt: safeDate(mapped.publishedAt),
      peak: String(mapped.peak ?? 'Des 2026').trim(),
      windowLabel: String(mapped.windowLabel ?? '30 hari').trim(),
      thumb: safeUrl(mapped.thumb, defaultThumb),
      likes: 0,
      bars: [42, 56, 61, 74, 68, 84, 96],
      related,
    };
    records.push(item as unknown as T);
  });

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    ok: true,
    records,
    preview: {
      section,
      format: parsed.format,
      totalRows: parsed.rows.length,
      validCount: records.length,
      duplicateCount,
      errorCount,
      warningCount,
      mappings,
      issues,
      previewRows: records.slice(0, 8),
    },
  };
}

export const IMPORT_TEMPLATES: Record<ImportSection, { json: string; csv: string }> = {
  content: {
    json: JSON.stringify(
      [
        {
          id: 'vid_demo_01',
          title: 'Review jujur serum niacinamide 10% bikin bekas jerawat pudar 7 hari',
          productName: 'Serum Niacinamide 10% Glowing 20ml',
          creator: 'Nadia Beauty',
          handle: '@nadiabeauty.id',
          cat: 'Kecantikan & Perawatan Diri',
          subcat: 'Perawatan Wajah',
          priceIdr: 59000,
          sold: 4250,
          views: 685000,
          likes: 34200,
          durationSec: 38,
          publishedAt: '2026-12-21',
          badge: 'Viral',
        },
      ],
      null,
      2
    ),
    csv: [
      'judul,produk,kreator,handle,kategori,harga,terjual,views,durasi,tanggal',
      '"Unboxing TWS gaming low latency di bawah 150rb",TWS Pro X5,Raka Tech,@rakatech.id,Elektronik,129000,1850,420000,45,2026-12-22',
    ].join('\n'),
  },
  products: {
    json: JSON.stringify(
      [
        {
          id: 'prod_demo_01',
          name: 'TWS Wireless Bluetooth 5.4 Low Latency ANC',
          shop: 'SoundCore Nusantara',
          cat: 'Elektronik',
          subcat: 'Audio & Earphone',
          priceIdr: 139000,
          commPct: 14,
          sold7d: 3120,
          publishedAt: '2026-12-22',
          badge: 'Komisi Tinggi',
        },
      ],
      null,
      2
    ),
    csv: [
      'nama_produk,toko,kategori,subkategori,harga,komisi,terjual_7h,tanggal',
      '"Sunscreen Gel SPF 50+ PA++++ 50ml",GlowLab Official,Kecantikan & Perawatan Diri,Perawatan Wajah,69000,15,4800,2026-12-22',
    ].join('\n'),
  },
  keywords: {
    json: JSON.stringify(
      [
        {
          id: 'kw_demo_01',
          kw: 'serum niacinamide lokal',
          cat: 'Kecantikan & Perawatan Diri',
          subcat: 'Perawatan Wajah',
          vol: 185000,
          sales: 12400,
          growth: 42.5,
          comp: 'Medium',
          peak: 'Des 2026',
          related: ['serum mencerahkan', 'skincare bekas jerawat'],
        },
      ],
      null,
      2
    ),
    csv: [
      'keyword,kategori,subkategori,volume,penjualan,growth,kompetisi,terkait',
      '"tws gaming murah",Elektronik,Audio & Earphone,98000,5200,31.2,Low,"earphone bluetooth;headset gaming"',
    ].join('\n'),
  },
};
