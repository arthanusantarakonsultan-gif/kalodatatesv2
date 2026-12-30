import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCompactIDR,
  formatCompactNumber,
  formatDuration,
  formatGrowth,
  formatIDR,
  slugifyCategory,
} from './format';
import {
  buildCategoryNodesFromTree,
  buildSubcategoriesMap,
  collectDescendantIds,
  getChildCategories,
  getRootCategories,
  matchCategoryByNameOrAlias,
} from './categories';
import {
  computeProductSummary,
  filterAndSortContent,
  filterAndSortKeywords,
  filterAndSortProducts,
} from './research-logic';
import { analyzeRawImportInput, normalizeAndValidateImport, parseIndonesianNumber } from './import-engine';
import {
  buildCandidateProductUrls,
  buildCanonicalTikTokVideoUrl,
  isAllowedLocalImagePath,
  isAllowedMarketplaceUrl,
  isAllowedMediaCdnUrl,
  isAllowedTikTokVideoUrl,
  isMarketplaceChallengeHtml,
  isProductNotFoundHtml,
  isShortlinkHost,
  parseProductInput,
  parseTikTokVideoInput,
  sanitizeDownloadFilename,
  upgradeToOriginalImageUrl,
} from './media-parsers';
import { extractTikTokFromUniversalDataHtml, inspectTikTokPageStatus } from '../../server/tiktok-video-service';
import {
  DEFAULT_PROMPT_TEMPLATES,
  parsePromptResultJson,
  preserveLongNumericIds,
  renderPromptTemplate,
  validatePromptResultRows,
} from './prompt-engine';
import type { ContentItem, KeywordItem, ProductItem } from '../types';

test('format utilities produce consistent Indonesian output', () => {
  assert.equal(formatIDR(1250000), 'Rp1.250.000');
  assert.equal(formatCompactIDR(1500000), 'Rp1,5 jt');
  assert.equal(formatCompactIDR(999999), 'Rp1 jt');
  assert.equal(formatCompactNumber(24500), '24,5 rb');
  assert.equal(formatGrowth(18.4), '+18,4%');
  assert.equal(formatDuration(95), '1:35');
  assert.equal(slugifyCategory('Kecantikan & Perawatan'), 'kecantikan-dan-perawatan');
});

test('3-level category helpers build, query, and cascade descendants', () => {
  const nodes = buildCategoryNodesFromTree({
    'Kecantikan & Perawatan': {
      'Perawatan Wajah': ['Serum', 'Sunscreen'],
      Makeup: ['Lip Tint'],
    },
    Elektronik: {
      Audio: ['TWS'],
    },
  });

  const roots = getRootCategories(nodes);
  assert.equal(roots.length, 2);
  const subMap = buildSubcategoriesMap(nodes);
  assert.deepEqual(subMap['Kecantikan & Perawatan'], ['Perawatan Wajah', 'Makeup']);

  const children = getChildCategories(nodes, roots[0].id);
  assert.equal(children.length, 2);

  const descendants = collectDescendantIds(nodes, roots[0].id);
  assert.equal(descendants.size, 6); // 1 root + 2 lvl2 + 3 lvl3

  const matched = matchCategoryByNameOrAlias(nodes, 'elektronik', 1);
  assert.equal(matched?.name, 'Elektronik');
});

test('research-logic filters and sorts content, products, and keywords', () => {
  const sampleProducts: ProductItem[] = [
    { id: 'p1', name: 'Serum A', shop: 'Toko 1', cat: 'Beauty', subcat: 'Wajah', publishedAt: '2026-12-20', country: 'Indonesia', priceIdr: 50000, commPct: 12, sold7d: 100, gmvIdr: 5000000, likes: 10, thumb: '' },
    { id: 'p2', name: 'TWS B', shop: 'Toko 2', cat: 'Tech', subcat: 'Audio', publishedAt: '2026-12-21', country: 'Indonesia', priceIdr: 150000, commPct: 18, sold7d: 50, gmvIdr: 7500000, likes: 20, thumb: '' },
  ];
  const highComm = filterAndSortProducts(sampleProducts, {
    query: '',
    cat: 'Semua',
    subcat: 'Semua',
    commFilter: 'gt15',
    sortBy: 'gmv',
  });
  assert.equal(highComm.length, 1);
  assert.equal(highComm[0].id, 'p2');

  const summary = computeProductSummary(sampleProducts);
  assert.equal(summary.totalGmv, 12500000);
  assert.equal(summary.avgCommission, 15);

  const sampleContent: ContentItem[] = [
    { id: 'c1', title: 'Review Serum', productName: 'Serum A', creator: 'Ana', handle: '@ana', cat: 'Beauty', subcat: 'Wajah', country: 'Indonesia', priceIdr: 50000, sold: 500, views: 10000, likes: 500, comments: 50, shares: 50, durationSec: 30, durationLabel: '0:30', publishedAt: '2026-12-21', thumb: '', videoUrl: '', shopUrl: '', engagementRate: 6.0 },
    { id: 'c2', title: 'Old Video', productName: 'Serum B', creator: 'Budi', handle: '@budi', cat: 'Beauty', subcat: 'Wajah', country: 'Indonesia', priceIdr: 60000, sold: 900, views: 80000, likes: 1200, comments: 80, shares: 80, durationSec: 45, durationLabel: '0:45', publishedAt: '2026-11-01', thumb: '', videoUrl: '', shopUrl: '', engagementRate: 1.7 },
  ];
  const recent = filterAndSortContent(sampleContent, {
    query: '',
    cat: 'Semua',
    subcat: 'Semua',
    country: 'Semua',
    period: '7',
    sortBy: 'sold',
    referenceIsoDate: '2026-12-23T00:00:00Z',
  });
  assert.equal(recent.length, 1);
  assert.equal(recent[0].id, 'c1');

  const sampleKw: KeywordItem[] = [
    { id: 'k1', kw: 'serum glowing', cat: 'Beauty', subcat: 'Wajah', vol: 120000, sales: 5000, growth: 25, comp: 'Low', publishedAt: '2026-12-20', peak: 'Des 2026', windowLabel: '30h', thumb: '', likes: 0, bars: [], related: ['niacinamide'] },
    { id: 'k2', kw: 'tws murah', cat: 'Tech', subcat: 'Audio', vol: 80000, sales: 3200, growth: 40, comp: 'High', publishedAt: '2026-12-20', peak: 'Des 2026', windowLabel: '30h', thumb: '', likes: 0, bars: [], related: [] },
  ];
  const lowComp = filterAndSortKeywords(sampleKw, { query: 'niacinamide', cat: 'Semua', subcat: 'Semua', comp: 'Low', sortBy: 'growth' });
  assert.equal(lowComp.length, 1);
  assert.equal(lowComp[0].id, 'k1');
});

test('import-engine parses Indonesian CSV numbers, auto-maps headers, and catches errors', () => {
  assert.equal(parseIndonesianNumber('Rp49.500'), 49500);
  assert.equal(parseIndonesianNumber('1,5 jt'), 1500000);
  assert.equal(parseIndonesianNumber('24 rb'), 24000);

  const csv = [
    'nama_produk,toko,kategori,harga,komisi,terjual_7h',
    '"Sunscreen Gel SPF 50",GlowLab,Kecantikan,Rp69.000,15,2400',
    '"",BadShop,Kecantikan,10000,5,10',
  ].join('\n');

  const res = normalizeAndValidateImport<ProductItem>('products', csv, new Set(['existing_1']));
  assert.equal(res.ok, true);
  assert.equal(res.preview?.format, 'csv');
  assert.equal(res.preview?.totalRows, 2);
  assert.equal(res.preview?.validCount, 1);
  assert.equal(res.preview?.errorCount, 1);
  assert.equal(res.records[0].priceIdr, 69000);
  assert.equal(res.records[0].gmvIdr, 69000 * 2400);
  assert.equal(res.preview?.mappings.find((m) => m.sourceHeader === 'nama_produk')?.targetField, 'name');
});

test('import-engine supports URL-only rows when allowMissingTitleForEnrich is enabled', () => {
  const json = JSON.stringify([
    { shopUrl: 'https://shop-id.tokopedia.com/pdp/1733562465263911995' },
  ]);
  const strict = normalizeAndValidateImport<ProductItem>('products', json, new Set(), '', false);
  assert.equal(strict.preview?.errorCount, 1);

  const enrichable = normalizeAndValidateImport<ProductItem>('products', json, new Set(), '', true);
  assert.equal(enrichable.preview?.validCount, 1);
  assert.equal(enrichable.preview?.errorCount, 0);
  assert.equal(enrichable.records[0].shopUrl, 'https://shop-id.tokopedia.com/pdp/1733562465263911995');
});

test('media-parsers validate hosts, extract IDs, upgrade CDN URLs, and sanitize filenames', () => {
  assert.equal(isAllowedMarketplaceUrl('https://shop-id.tokopedia.com/pdp/1733562465263911995'), true);
  assert.equal(isAllowedMarketplaceUrl('https://www.tiktok.com/@user/video/7704991935164878087'), true);
  assert.equal(isAllowedMarketplaceUrl('http://127.0.0.1:3000/api/health'), false);
  assert.equal(isAllowedMarketplaceUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedMarketplaceUrl('https://evil.example/tiktok.com/video/123'), false);

  assert.equal(isAllowedMediaCdnUrl('https://p16-sign-sg.tiktokcdn.com/obj/foo.jpeg'), true);
  assert.equal(isAllowedMediaCdnUrl('https://images.tokopedia.net/img/cache/700/sample.jpg'), true);
  assert.equal(isAllowedMediaCdnUrl('http://192.168.1.1/secret.jpg'), false);

  const prodId = parseProductInput('1733562465263911995');
  assert.equal(prodId.kind, 'id');
  assert.equal(prodId.productId, '1733562465263911995');

  const prodUrl = parseProductInput('https://shop-id.tokopedia.com/pdp/1738843871477400700');
  assert.equal(prodUrl.kind, 'url');
  assert.equal(prodUrl.productId, '1738843871477400700');

  const badProd = parseProductInput('http://127.0.0.1/secret');
  assert.equal(badProd.kind, 'invalid');

  const vidUrl = parseTikTokVideoInput('https://www.tiktok.com/@liuxingsheng3/video/7704991935164878087');
  assert.equal(vidUrl.kind, 'url');
  assert.equal(vidUrl.videoId, '7704991935164878087');

  const badVid = parseTikTokVideoInput('https://evil.example/tiktok.com/@a/video/7704991935164878087');
  assert.equal(badVid.kind, 'invalid');

  assert.equal(
    upgradeToOriginalImageUrl('https://p16-oec-sg.ibyteimg.com/tos-alisg-i-aphluv4xwc-sg/abc~tplv-aphluv4xwc-resize-webp:800:800.webp', 'jpeg'),
    'https://p16-oec-sg.ibyteimg.com/tos-alisg-i-aphluv4xwc-sg/abc~tplv-aphluv4xwc-origin-jpeg.jpeg'
  );

  assert.equal(sanitizeDownloadFilename('../../bad name!.jpg\r\n'), '.._.._bad_name_.jpg');
});

test('buildCandidateProductUrls routes shop-id.tiktok.com product URLs to shop-id.tokopedia.com/pdp first', () => {
  const candidates = buildCandidateProductUrls(
    '1737780698304775298',
    'https://shop-id.tiktok.com/view/product/1737780698304775298'
  );
  assert.equal(candidates[0], 'https://shop-id.tokopedia.com/pdp/1737780698304775298');
  assert.equal(candidates.includes('https://shop-id.tokopedia.com/pdp/product/1737780698304775298'), true);
  assert.equal(candidates.some((u) => /shop-id\.tiktok\.com/i.test(u)), false);
});

test('parseProductInput extracts IDs from query params and trailing URL segments', () => {
  assert.equal(
    parseProductInput('https://shop-id.tokopedia.com/pdp?product_id=1737780698304775298').productId,
    '1737780698304775298'
  );
  assert.equal(
    parseProductInput('https://www.tiktok.com/view?item_id=1733562465263911995').productId,
    '1733562465263911995'
  );
  assert.equal(
    parseProductInput('https://shop-id.tokopedia.com/pdp?pdp_id=1738843871477400700').productId,
    '1738843871477400700'
  );
  assert.equal(
    parseProductInput('https://shop-id.tokopedia.com/some/slug/1737780698304775298').productId,
    '1737780698304775298'
  );
});

test('isAllowedLocalImagePath allows safe /images/ paths and blocks traversal', () => {
  assert.equal(isAllowedLocalImagePath('/images/produk-1.jpg'), true);
  assert.equal(isAllowedLocalImagePath('/images/nested/thumb.webp'), true);
  assert.equal(isAllowedLocalImagePath('/images/../server.ts'), false);
  assert.equal(isAllowedLocalImagePath('/images/%2e%2e/secret.txt'), false);
  assert.equal(isAllowedLocalImagePath('/images\\secret.jpg'), false);
  assert.equal(isAllowedLocalImagePath('/etc/passwd'), false);
});

test('HTML classifiers detect challenge pages, not-found, and inactive products', () => {
  assert.equal(isMarketplaceChallengeHtml('<title>Security Check</title><script>window.__PROMISE_LUCIFER=1</script>'), true);
  assert.equal(isMarketplaceChallengeHtml('<html><body><div id="ssr-challenge-config"></div></body></html>'), true);
  assert.equal(isMarketplaceChallengeHtml('<html><body>' + 'a'.repeat(1600) + '</body></html>'), false);

  assert.equal(isProductNotFoundHtml('<html><body>Produk normal</body></html>', 404), 'NOT_FOUND');
  assert.equal(isProductNotFoundHtml('<html><body>Produk tidak ditemukan di toko ini</body></html>', 200), 'NOT_FOUND');
  assert.equal(isProductNotFoundHtml('<html><body>This product is no longer available</body></html>', 200), 'PRODUCT_INACTIVE');
  assert.equal(isProductNotFoundHtml('<html><body>Harga promo hari ini</body></html>', 200), null);
});

test('extractTikTokFromUniversalDataHtml extracts prioritized variants, stats, and trusted music', () => {
  const payload = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id: '7704991935164878087',
            desc: 'Unboxing sarimbit viral lebaran #tiktokshop',
            author: {
              uniqueId: 'tokosarimbit',
              nickname: 'Toko Sarimbit ID',
              avatarLarger: 'https://p16-sign-sg.tiktokcdn.com/avatar.jpeg',
            },
            stats: {
              playCount: 125000,
              diggCount: 8400,
              commentCount: 310,
              shareCount: 450,
              collectCount: 920,
            },
            video: {
              duration: 28,
              width: 1080,
              height: 1920,
              originCover: 'https://p16-sign-sg.tiktokcdn.com/cover.jpeg',
              playAddr: 'https://v16-webapp-prime.tiktok.com/video/hd.mp4',
              downloadAddr: 'https://v16-webapp-prime.tiktok.com/video/wm.mp4',
              bitrateInfo: [
                {
                  GearName: 'normal_720_0',
                  Bitrate: 1200000,
                  PlayAddr: { UrlList: ['https://v16-webapp-prime.tiktok.com/video/720.mp4'], DataSize: 3100000 },
                },
                {
                  GearName: 'lower_540_0',
                  Bitrate: 550000,
                  PlayAddr: { UrlList: ['https://v16-webapp-prime.tiktok.com/video/540.mp4'], DataSize: 1500000 },
                },
              ],
            },
            music: {
              title: 'Sound Lebaran Viral',
              authorName: 'DJ Nusantara',
              playUrl: 'https://evil.example/untrusted.mp3',
            },
          },
        },
      },
    },
  };
  const html = `<!doctype html><html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
  const parsed = extractTikTokFromUniversalDataHtml(html, 'https://www.tiktok.com/@tokosarimbit/video/7704991935164878087');
  assert.ok(parsed);
  assert.equal(parsed.videoId, '7704991935164878087');
  assert.equal(parsed.source, 'live');
  assert.equal(parsed.sourceKind, 'rehydration');
  assert.equal(parsed.author, 'Toko Sarimbit ID');
  assert.equal(parsed.handle, '@tokosarimbit');
  assert.equal(parsed.width, 1080);
  assert.equal(parsed.height, 1920);
  assert.equal(parsed.stats.views, 125000);
  assert.equal(parsed.stats.comments, 310);
  assert.equal(parsed.stats.collects, 920);
  assert.equal(parsed.musicUrl, null);
  assert.equal(parsed.musicAuthor, 'DJ Nusantara');
  assert.deepEqual(
    parsed.variants.map((v) => v.label),
    ['Tanpa Watermark (HD)', 'Tanpa Watermark (SD)', 'Dengan Watermark', 'Thumbnail Cover (HD)']
  );
  assert.equal(parsed.variants[1].quality, 'lower_540_0');
  assert.equal(parsed.variants[2].watermark, true);
});

test('parseTikTokVideoInput handles bare Video IDs, all TikTok URL forms, and rejects non-TikTok hosts', () => {
  const bare = parseTikTokVideoInput('7704991935164878087');
  assert.equal(bare.kind, 'id');
  assert.equal(bare.videoId, '7704991935164878087');
  assert.equal(bare.url, null);

  const inText = parseTikTokVideoInput('Cek video viral ini 7704991935164878087 wajib tonton');
  assert.equal(inText.kind, 'id');
  assert.equal(inText.videoId, '7704991935164878087');

  const shortNoProto = parseTikTokVideoInput('vt.tiktok.com/ZS2kMockTest/');
  assert.equal(shortNoProto.kind, 'url');
  assert.equal(shortNoProto.url, 'https://vt.tiktok.com/ZS2kMockTest/');
  assert.equal(isShortlinkHost(shortNoProto.url!), true);

  const tShort = parseTikTokVideoInput('https://www.tiktok.com/t/ZT8MockShort/');
  assert.equal(tShort.kind, 'url');
  assert.equal(isShortlinkHost(tShort.url!), true);

  const mobile = parseTikTokVideoInput('https://m.tiktok.com/v/7704991935164878087.html');
  assert.equal(mobile.kind, 'url');
  assert.equal(mobile.videoId, '7704991935164878087');

  const playerUrl = parseTikTokVideoInput('https://www.tiktok.com/player/v1/7704991935164878087');
  assert.equal(playerUrl.kind, 'url');
  assert.equal(playerUrl.videoId, '7704991935164878087');

  const queryId = parseTikTokVideoInput('https://www.tiktok.com/share/video?share_item_id=7704991935164878087');
  assert.equal(queryId.kind, 'url');
  assert.equal(queryId.videoId, '7704991935164878087');

  const shorthand = parseTikTokVideoInput('@liuxingsheng3/video/7704991935164878087');
  assert.equal(shorthand.kind, 'url');
  assert.equal(shorthand.videoId, '7704991935164878087');
  assert.equal(shorthand.url, 'https://www.tiktok.com/@liuxingsheng3/video/7704991935164878087');

  assert.equal(isAllowedTikTokVideoUrl('https://shop-id.tokopedia.com/pdp/1737780698304775298'), false);
  assert.equal(parseTikTokVideoInput('https://shop-id.tokopedia.com/pdp/1737780698304775298').kind, 'invalid');
  assert.equal(buildCanonicalTikTokVideoUrl('7704991935164878087'), 'https://www.tiktok.com/@_/video/7704991935164878087');
  assert.equal(buildCanonicalTikTokVideoUrl('7704991935164878087', '@liuxingsheng3'), 'https://www.tiktok.com/@liuxingsheng3/video/7704991935164878087');
});

test('extractTikTokFromUniversalDataHtml parses api-data format, reconstructs @handle canonicalUrl, and classifies status codes', () => {
  const apiDataPayload = {
    videoDetail: {
      statusCode: 0,
      itemInfo: {
        itemStruct: {
          id: '7704991935164878087',
          desc: 'Review produk viral hari ini',
          author: {
            uniqueId: 'liuxingsheng3',
            nickname: 'Liuxing Sheng',
            avatarLarger: 'https://p16-sign-sg.tiktokcdn.com/av.jpeg',
          },
          stats: {
            playCount: 479900,
            diggCount: 15200,
            commentCount: 430,
            shareCount: 810,
            collectCount: 2100,
          },
          video: {
            duration: 132,
            width: 576,
            height: 1014,
            originCover: 'https://p16-sign-sg.tiktokcdn.com/orig.jpeg',
            playAddr: '',
            downloadAddr: '',
          },
          music: {
            title: 'Original Sound — Liuxing Sheng',
            authorName: 'Liuxing Sheng',
            playUrl: 'https://v16m.tiktokcdn.com/audio/sample.mp3',
          },
        },
      },
    },
  };
  const apiHtml = `<!doctype html><html><body><script id="api-data" type="application/json">${JSON.stringify(apiDataPayload)}</script></body></html>`;
  const parsed = extractTikTokFromUniversalDataHtml(apiHtml, 'https://www.tiktok.com/@_/video/7704991935164878087', '7704991935164878087');
  assert.ok(parsed);
  assert.equal(parsed.canonicalUrl, 'https://www.tiktok.com/@liuxingsheng3/video/7704991935164878087');
  assert.equal(parsed.author, 'Liuxing Sheng');
  assert.equal(parsed.handle, '@liuxingsheng3');
  assert.equal(parsed.musicUrl, 'https://v16m.tiktokcdn.com/audio/sample.mp3');
  assert.equal(parsed.stats.views, 479900);

  const notFoundHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 10204, statusMsg: "item doesn't exist" } },
  })}</script>`;
  assert.equal(inspectTikTokPageStatus(notFoundHtml).mappedError, 'NOT_FOUND');

  const geoBlockedHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 10231, statusMsg: 'cross_border_violation' } },
  })}</script>`;
  assert.equal(inspectTikTokPageStatus(geoBlockedHtml).mappedError, 'ACCESS_RESTRICTED');
});

test('universal JSON parser handles nested API wrappers, TikTok/Apify fields, markdown fences, trailing commas, and NDJSON', () => {
  const nestedApiJson = JSON.stringify({
    status: 'ok',
    data: {
      videos: [
        {
          aweme_id: '7400001',
          desc: 'Review Serum Niacinamide 10% Bikin Cerah',
          create_time: 1766275200,
          author: { uniqueId: 'nadiabeauty', nickname: 'Nadia Beauty' },
          stats: { playCount: 450000, diggCount: 22500, commentCount: 420, shareCount: 810 },
          video: { duration: 42, cover: 'https://example.com/cover.jpg' },
          product: { name: 'Serum Niacinamide 20ml', priceIdr: 59000, category: 'Kecantikan', totalSold: 1250 },
        },
      ],
    },
  });

  const analysis = analyzeRawImportInput(nestedApiJson);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.suggestedSection, 'content');
  assert.equal(analysis.rowCount, 1);

  const resNested = normalizeAndValidateImport<ContentItem>('content', nestedApiJson, new Set());
  assert.equal(resNested.ok, true);
  assert.equal(resNested.records.length, 1);
  assert.equal(resNested.records[0].title, 'Review Serum Niacinamide 10% Bikin Cerah');
  assert.equal(resNested.records[0].handle, '@nadiabeauty');
  assert.equal(resNested.records[0].views, 450000);
  assert.equal(resNested.records[0].sold, 1250);
  assert.equal(resNested.records[0].productName, 'Serum Niacinamide 20ml');
  assert.equal(resNested.records[0].durationSec, 42);

  // Markdown-fenced JSON with trailing comma
  const fencedWithTrailingComma = [
    '```json',
    '[',
    '  { "nama_produk": "TWS ANC Pro", "toko": "AudioID", "harga": "Rp149.000", "komisi": 15, "terjual_7h": 800, },',
    ']',
    '```',
  ].join('\n');
  const resFenced = normalizeAndValidateImport<ProductItem>('products', fencedWithTrailingComma, new Set());
  assert.equal(resFenced.ok, true);
  assert.equal(resFenced.records.length, 1);
  assert.equal(resFenced.records[0].name, 'TWS ANC Pro');
  assert.equal(resFenced.records[0].priceIdr, 149000);

  // NDJSON (JSON Lines)
  const ndjson = [
    '{"kw":"serum glowing","vol":120000,"growth":45,"comp":"Low"}',
    '{"kw":"tws gaming","vol":85000,"growth":22,"comp":"Medium"}',
  ].join('\n');
  const kwAnalysis = analyzeRawImportInput(ndjson);
  assert.equal(kwAnalysis.ok, true);
  assert.equal(kwAnalysis.suggestedSection, 'keywords');
  const resNd = normalizeAndValidateImport<KeywordItem>('keywords', ndjson, new Set());
  assert.equal(resNd.ok, true);
  assert.equal(resNd.records.length, 2);

  // Kalodata/TikTokShop minimal video_id + product_id + total_sales + gmv format
  const minimalVideoJson = JSON.stringify([
    {
      video_id: '7713195567999913236',
      total_sales: 4250,
      gmv: 192350000,
      product_id: '1737780698304775298',
      komisi_persen: 5,
      estimasi_komisi: 9617500,
    },
  ]);
  const minAnalysis = analyzeRawImportInput(minimalVideoJson);
  assert.equal(minAnalysis.ok, true);
  assert.equal(minAnalysis.suggestedSection, 'content');
  const resMin = normalizeAndValidateImport<ContentItem>('content', minimalVideoJson, new Set(), '', true);
  assert.equal(resMin.ok, true);
  assert.equal(resMin.records.length, 1);
  assert.equal(resMin.records[0].id, '7713195567999913236');
  assert.equal(resMin.records[0].sold, 4250);
  assert.equal(resMin.records[0].priceIdr, Math.round(192350000 / 4250));
  assert.equal(resMin.records[0].videoUrl, 'https://www.tiktok.com/@_/video/7713195567999913236');
  assert.equal(resMin.records[0].shopUrl, 'https://shop-id.tokopedia.com/pdp/1737780698304775298');
});

test('prompt-engine renders placeholders for all 3 types without leftovers', () => {
  for (const type of ['konten_trending', 'produk_trending', 'keyword_volume'] as const) {
    const res = renderPromptTemplate({
      body: DEFAULT_PROMPT_TEMPLATES[type].body,
      kategori: 'Womenswear & Underwear > Women\'s Tops > Kaos',
      hari: 7,
      jumlah: 25,
      tanggal: '2026-12-30',
    });
    assert.deepEqual(res.unresolved, []);
    assert.ok(res.text.includes('7 hari'));
    assert.ok(res.text.includes('2026-12-30'));
    assert.ok(res.text.includes('Womenswear & Underwear > Women\'s Tops > Kaos'));
    if (type !== 'keyword_volume') {
      assert.ok(res.text.includes('25'));
    }
  }
});

test('prompt-engine preserves 19-digit numeric IDs, strips fences, handles trailing commas and empty arrays', () => {
  // 19-digit numeric ID unquoted in raw JSON
  const rawWithNumId = `Berikut hasilnya:\n\`\`\`json\n[\n  {"video_id":7713195567999913236,"product_id":1737780698304775298,"total_sales":4250,"gmv":192350000,"komisi_persen":5,"estimasi_komisi":9617500,}\n]\n\`\`\`\nSelesai.`;
  const preserved = preserveLongNumericIds(rawWithNumId);
  assert.ok(preserved.includes('"7713195567999913236"'));
  assert.ok(preserved.includes('"1737780698304775298"'));

  const parsed = parsePromptResultJson(rawWithNumId);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.emptyArray, false);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].video_id, '7713195567999913236');
  assert.equal(parsed.rows[0].product_id, '1737780698304775298');

  // Empty array
  const empty = parsePromptResultJson('[]');
  assert.equal(empty.ok, true);
  assert.equal(empty.emptyArray, true);
  assert.equal(empty.rows.length, 0);

  // Concatenated objects without brackets
  const concat = parsePromptResultJson('{"product_id":1729645259941972446,"harga_produk_idr":100000,"komisi_persen":10,"komisi_idr":10000,"total_sales":50,"gmv_idr":5000000} {"product_id":1731587012500817062,"harga_produk_idr":50000,"komisi_persen":5,"komisi_idr":2500,"total_sales":20,"gmv_idr":1000000}');
  assert.equal(concat.ok, true);
  assert.equal(concat.rows.length, 2);
  assert.equal(concat.rows[0].product_id, '1729645259941972446');
});

test('prompt-engine validates rows, detects errors, duplicates, updates, and warnings', () => {
  const existing = new Set(['7713195567999913236']);
  const v = validatePromptResultRows({
    type: 'konten_trending',
    existingIds: existing,
    rows: [
      { video_id: '7713195567999913236', total_sales: 100, gmv: 1000000, product_id: null, komisi_persen: 10, estimasi_komisi: 100000 }, // Update
      { video_id: '7711921932425399573', total_sales: 100, gmv: 1000000, product_id: null, komisi_persen: 10, estimasi_komisi: 50000 },  // Baru + warning (>2%)
      { video_id: '7711921932425399573', total_sales: 100, gmv: 1000000, product_id: null, komisi_persen: 10, estimasi_komisi: 100000 }, // Duplikat
      { video_id: '12345', total_sales: -5, gmv: 1000, product_id: 'abc', komisi_persen: 99, estimasi_komisi: 10 }, // Bermasalah
    ],
  });
  assert.equal(v.counts.update, 1);
  assert.equal(v.counts.baru, 1);
  assert.equal(v.counts.duplikat, 1);
  assert.equal(v.counts.bermasalah, 1);
  assert.ok(v.validated[1].warnings.length > 0);
  assert.ok(v.validated[3].errors.length >= 4);
});




