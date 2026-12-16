import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../frontend-next/package.json',import.meta.url));const ts=require('typescript');
function load(file,deps){const code=ts.transpileModule(fs.readFileSync(new URL('../frontend-next/src/'+file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;const module={exports:{}};new Function('require','module','exports',code)(name=>{assert.ok(name in deps,name);return deps[name]},module,module.exports);return module.exports}
const chapter={id:'chapter',mangaId:'manga',number:3,title:'Chapter 3',language:'vi',publishedAt:'2026-10-30T00:00:00Z'};
const manga={id:'manga',title:'Story',chapters:[],genres:[],author:'Chưa rõ'};
let now=Date.now(),locked=false,metadataFailure=false,imageFailure=false,requests=0;
const entries=new Map();
const api=load('lib/catalog-service.ts',{
 './db':{ensureDbInitialized:async()=>{},sql:async strings=>strings.join('').includes('IsLocked')&&locked?[{IsLocked:true}]:[]},
 './cache':{cacheGet:async key=>key.startsWith('manga:detail:')?manga:key.startsWith('catalog:merged-chapters:')?[chapter]:null,
 cacheRead:async key=>{if(key.startsWith('catalog:merged-chapters:'))return {value:[chapter],fresh:true};const e=entries.get(key);return e&&e.stale>now?{value:e.value,fresh:e.expires>now}:null},
 cacheSet:async(key,value,ttl,stale)=>entries.set(key,{value,expires:now+ttl*1000,stale:now+(ttl+stale)*1000})},
 './mangadex-catalog':{mangaDexGet:async path=>{requests++;if(path.startsWith('/chapter/')){if(metadataFailure)throw Error('source reset');return{data:{id:chapter.id,attributes:{chapter:'3',translatedLanguage:'vi',pages:1},relationships:[{type:'manga',id:'manga'}]}}}if(imageFailure)throw Error('image server unavailable');return{baseUrl:'https://images.example.com',chapter:{hash:'hash',data:['page.jpg']}}}},
 './mangadex-reader':load('lib/mangadex-reader.ts',{}),
 './truyengg-catalog':{getGgReader:async()=>null},'./source-references':{findGgReference:async()=>null},
 './catalog-cache':{},'./catalog-pagination':{},'./chapter-source-sync':{},'./chapter-source-links':{},'./truyengg-parser':{}
});
const concurrent = await Promise.all(Array.from({ length: 5 }, () => api.getChapterReader('chapter')));
for (const reader of concurrent) assert.equal(reader.pages.length, 1);
assert.equal(requests, 2, 'Concurrent readers share one metadata request and one image-server request');
assert.equal((await api.getChapterReader('chapter')).pages.length,1);assert.equal(requests,2,'Repeated reads must reuse source metadata and a still-valid image server');
locked=true;assert.equal(await api.getChapterReader('chapter'),null);assert.equal(requests,2,'Cached responses must not bypass chapter publication restrictions');locked=false;
now+=61000;imageFailure=true;await assert.rejects(api.getChapterReader('chapter'),/image server unavailable/,'Expired image server addresses must never be served as stale');
imageFailure=false;metadataFailure=true;now+=300000;
assert.equal((await api.getChapterReader('chapter')).pages.length,1,'Cached chapter metadata may survive a source outage while the image server refreshes normally');
const beforeNonV4 = requests;
assert.equal(await api.getChapterReader('315453ba-413d-c703-dc9e-bf21897c4981'), null, 'Non-UUIDv4 chapter IDs missing from TruyenGG/local DB must return null without calling MangaDex');
assert.equal(requests, beforeNonV4, 'Non-UUIDv4 chapter IDs must not trigger MangaDex HTTP requests');

let sourceFailure=true,missing=false;
const ready={chapter,manga,pages:['https://images.example.com/page.jpg'],navigation:[chapter]};
const page=load('app/chuong/[id]/page.tsx',{
 'react/jsx-runtime':require('react/jsx-runtime'),'react':{cache:fn=>fn},'next/link':{default:'link'},'next/navigation':{notFound:()=>{throw Error('not-found')}},
 './client':{default:'reader-client'},'@/lib/seo-data':{loadReader:async()=>{if(sourceFailure)throw Error('socket hang up');return missing?null:ready}},
 '@/lib/reader-logging':{logReaderSourceFailure:()=>{}},'@/lib/source-references':{findGgReference:async()=>null},'@/lib/truyengg-parser':{GG_ORIGIN:'https://example.test'},
 '@/lib/mangadex-catalog':{MangaDexUnavailableError:class extends Error {}},
 '@/lib/seo':{pageMetadata:title=>({title}),absoluteUrl:path=>'https://dokitruyen.com'+path,breadcrumbSchema:()=>({})},'@/components/seo/json-ld':{JsonLd:'json-ld'}
});
const log=console.error;let failed,metadata;
try{console.error=()=>{};failed=await page.default({params:Promise.resolve({id:'chapter'})});metadata=await page.generateMetadata({params:Promise.resolve({id:'chapter'})})}finally{console.error=log}
assert.equal(failed.props.initialData,null);assert.equal(failed.props.chapterId,'chapter');assert.match(failed.props.initialError,/Vui lòng thử lại/);assert.equal(metadata.robots.index,false,'Transient reader failures must not be indexed as chapter content');
sourceFailure=false;const successful=await page.default({params:Promise.resolve({id:'chapter'})});assert.equal(successful.props.children.at(-1).props.initialData,ready);
missing=true;await assert.rejects(page.default({params:Promise.resolve({id:'chapter'})}),/not-found/,'A missing chapter must retain its 404 behavior');
console.log('Reader source caching, image-address expiry, publication guards and SSR retry recovery passed');

const ggOrigin = 'https://truyengg.test';
const ggEntries = new Map();
const ggCalls = new Map();
const ggChapters = ['warm', 'cold', 'other'].map(id => ({ ...chapter, id }));
const chapterRef = id => ({ id, path: `/chapter/${id}`, mangaId: manga.id });
const ggReferences = {
  findGgReference: async (id, kind) => kind === 'manga'
    ? { id, path: '/story', mangaId: id }
    : ggChapters.some(chapter => chapter.id === id) ? chapterRef(id) : null,
  saveGgReferences: async () => {},
};
const gg = load('lib/truyengg-catalog.ts', {
  'node:crypto': require('node:crypto'),
  './cache': {
    cacheRead: async key => {
      const entry = ggEntries.get(key);
      return entry && entry.staleUntil > now ? { value: entry.value, fresh: entry.expires > now } : null;
    },
    cacheSet: async (key, value, ttl, stale) => {
      ggEntries.set(key, { value, expires: now + ttl * 1000, staleUntil: now + (ttl + stale) * 1000 });
    },
  },
  './rotating-proxy': { isRotatingProxyEnabled: () => false }, './source-references': ggReferences,
  './truyengg-parser': {
    GG_ORIGIN: ggOrigin,
    parseGgReaderPages: html => html === 'valid reader' ? ready.pages : [],
    parseGgDetail: html => ({ manga, refs: [], chapters: html === 'incomplete story' ? [] : ggChapters }),
  },
});
const originalFetch = globalThis.fetch;
const originalNow = Date.now;
const oldRelay = process.env.TRUYENGG_PROXY_URL;
const oldWarn = console.warn;
let incomplete = false;
let limited = false;
try {
  Date.now = () => now;
  globalThis.fetch = async input => {
    const url = new URL(input);
    ggCalls.set(url.pathname, (ggCalls.get(url.pathname) || 0) + 1);
    if (limited) return new Response('', { status: 429 });
    if (url.pathname === '/story') return new Response(incomplete ? 'incomplete story' : 'story');
    return new Response(url.pathname === '/chapter/cold' ? 'maintenance page' : 'valid reader');
  };
  const warmReaders = await Promise.all(Array.from({ length: 5 }, () => gg.getGgReader('warm')));
  for (const reader of warmReaders) assert.deepEqual(reader.pages, ready.pages);
  assert.equal(ggCalls.get('/chapter/warm'), 1);

  await assert.rejects(gg.getGgReader('cold'), gg.TruyenGgUnavailableError);
  await assert.rejects(gg.getGgReader('cold'), gg.TruyenGgUnavailableError);
  assert.equal(ggCalls.get('/chapter/cold'), 1, 'Bad chapter HTML must not be cached as a successful response or immediately retried');
  assert.deepEqual((await gg.getGgReader('other')).pages, ready.pages, 'A broken chapter must not block an unrelated chapter');

  const originalSnapshot = [...ggEntries.values()].find(entry => entry.value?.chapter?.id === 'warm');
  now += 301_000;
  incomplete = true;
  assert.deepEqual((await gg.getGgReader('warm')).pages, ready.pages, 'A broken metadata refresh must retain the last complete reader');
  assert.ok([...ggEntries.values()].includes(originalSnapshot), 'Incomplete metadata must not replace the last-good reader');
  incomplete = false;
  limited = true;
  now += 301_000;
  const beforeLimit = ggCalls.get('/chapter/cold');
  await assert.rejects(gg.getGgReader('cold'), gg.TruyenGgUnavailableError);
  assert.equal(ggCalls.get('/chapter/cold'), beforeLimit + 1, 'HTTP 429 must not trigger another path to the same chapter');
  assert.deepEqual((await gg.getGgReader('warm')).pages, ready.pages, 'A source-wide rate limit must still serve earlier chapters');

  limited = false;
  now += 46_000;
  let translateAttempts = 0;
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.hostname === 'truyenggvn-com.translate.goog') {
      translateAttempts++;
      if (translateAttempts === 1) return new Response('rate limited', { status: 429 });
      return new Response(url.pathname === '/story' ? 'story' : 'valid reader');
    }
    return new Response('<title>Just a moment...</title>', { status: 403 });
  };
  try {
    assert.deepEqual((await gg.getGgReader('cold')).pages, ready.pages, 'A single transient translate.goog 429 must be retried and recover');
    assert.ok(translateAttempts >= 2, 'Translate fallback must retry after a transient 429');
  } finally {
    globalThis.fetch = savedFetch;
  }

  class MangaDexUnavailableError extends Error {}
  class MangaDexHttpError extends Error { constructor(status) { super(`MangaDex HTTP ${status}`); this.status = status; } }
  const { logReaderSourceFailure } = load('lib/reader-logging.ts', { './truyengg-catalog': gg, './mangadex-catalog': { MangaDexUnavailableError, MangaDexHttpError } });
  const warnings = [];
  const errors = [];
  console.warn = (...args) => warnings.push(args);
  console.error = (...args) => errors.push(args);
  const ggError = new gg.TruyenGgUnavailableError();
  logReaderSourceFailure('warm', ggError);
  logReaderSourceFailure('other', ggError);
  logReaderSourceFailure('warm', new Error('unexpected failure'));
  assert.equal(warnings.length, 1);
  assert.equal(errors.length, 1);
  now += 60_000;
  logReaderSourceFailure('warm', ggError);
  assert.equal(warnings.length, 2, 'A continuing outage must remain observable');
  logReaderSourceFailure('md', new MangaDexUnavailableError());
  logReaderSourceFailure('md-2', new MangaDexUnavailableError());
  logReaderSourceFailure('md-3', new MangaDexHttpError(429));
  assert.equal(warnings.length, 3, 'MangaDex warnings must use a separate cooldown and include MangaDexHttpError');
  assert.equal(errors.length, 1, 'MangaDexHttpError must not spam console.error');
} finally {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
  if (oldRelay === undefined) delete process.env.TRUYENGG_PROXY_URL;
  else process.env.TRUYENGG_PROXY_URL = oldRelay;
  console.warn = oldWarn;
  console.error = log;
}
console.log('TruyenGG reader snapshot, request backoff and warning suppression passed');
