const requiredEnvironment = [
  'REMOTE_SUPABASE_URL',
  'REMOTE_SUPABASE_ANON_KEY',
  'LOCAL_SUPABASE_REST_URL',
  'LOCAL_SUPABASE_SERVICE_ROLE_KEY',
];

for (const name of requiredEnvironment) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

const remoteUrl = process.env.REMOTE_SUPABASE_URL.replace(/\/$/, '');
const remoteKey = process.env.REMOTE_SUPABASE_ANON_KEY;
const localRestUrl = process.env.LOCAL_SUPABASE_REST_URL.replace(/\/$/, '');
const localServiceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
const pageSize = 500;
const columns = [
  'id',
  'politician_id',
  'hash',
  'event_type',
  'title',
  'description',
  'source',
  'source_url',
  'source_handle',
  'sentiment',
  'entities',
  'evidence_count',
  'diff_removed',
  'diff_added',
  'event_timestamp',
  'created_at',
  'trust_level',
  'valid_from',
  'valid_to',
  'extraction_model',
  'extraction_confidence',
  'pending_review',
];

function remoteHeaders(extra = {}) {
  return {
    apikey: remoteKey,
    Authorization: `Bearer ${remoteKey}`,
    ...extra,
  };
}

function localHeaders(extra = {}) {
  return {
    apikey: localServiceKey,
    Authorization: `Bearer ${localServiceKey}`,
    ...extra,
  };
}

async function publicCount(baseUrl, headers) {
  const url = new URL(`${baseUrl}/political_events`);
  url.searchParams.set('select', 'id');
  url.searchParams.set('pending_review', 'eq.false');
  const response = await fetch(url, {
    method: 'HEAD',
    headers: headers({ Prefer: 'count=exact', Range: '0-0' }),
  });
  if (!response.ok) throw new Error(`Count request failed (${response.status}): ${await response.text()}`);
  const contentRange = response.headers.get('content-range');
  const count = Number.parseInt(contentRange?.split('/')[1] ?? '', 10);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Invalid count response: ${contentRange}`);
  return count;
}

async function fetchEventPage({ baseUrl, headers, afterId, label }) {
  const url = new URL(`${baseUrl}/political_events`);
  url.searchParams.set('select', columns.join(','));
  url.searchParams.set('pending_review', 'eq.false');
  url.searchParams.set('order', 'id.asc');
  url.searchParams.set('limit', String(pageSize));
  if (afterId) url.searchParams.set('id', `gt.${afterId}`);
  const response = await fetch(url, { headers: headers() });
  if (!response.ok) throw new Error(`${label} page failed (${response.status}): ${await response.text()}`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error(`${label} page did not return an array`);
  if (rows.length > pageSize) throw new Error(`${label} page exceeded the ${pageSize}-row bound`);
  for (const row of rows) {
    if (row.pending_review !== false) throw new Error(`Refusing non-public event ${row.id ?? '<missing id>'}`);
    if (typeof row.id !== 'string' || typeof row.politician_id !== 'string') {
      throw new Error(`${label} event is missing its identifier or politician reference`);
    }
    const returnedColumns = Object.keys(row).sort();
    const expectedColumns = [...columns].sort();
    if (returnedColumns.join('\0') !== expectedColumns.join('\0')) {
      throw new Error(`Unexpected public event contract for ${row.id}: ${returnedColumns.join(',')}`);
    }
  }
  return rows;
}

function comparableRow(row) {
  return columns.map((column) => row[column]);
}

async function upsertLocal(rows) {
  if (rows.length === 0) return;
  const url = new URL(`${localRestUrl}/political_events`);
  url.searchParams.set('on_conflict', 'id');
  const response = await fetch(url, {
    method: 'POST',
    headers: localHeaders({
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new Error(`Local upsert failed (${response.status}): ${await response.text()}`);
}

const expectedCount = await publicCount(`${remoteUrl}/rest/v1`, remoteHeaders);
const seenIds = new Set();
const publicRows = [];
let afterId = null;
let previousId = null;
let fetchedCount = 0;
let fetchBatchCount = 0;

for (;;) {
  const rows = await fetchEventPage({
    baseUrl: `${remoteUrl}/rest/v1`,
    headers: remoteHeaders,
    afterId,
    label: 'Remote',
  });
  if (rows.length === 0) break;
  for (const row of rows) {
    if (seenIds.has(row.id)) throw new Error(`Duplicate remote event id: ${row.id}`);
    if (previousId && row.id.localeCompare(previousId) <= 0) {
      throw new Error(`Remote event ids are not strictly ordered: ${previousId}, ${row.id}`);
    }
    seenIds.add(row.id);
    previousId = row.id;
  }
  publicRows.push(...rows);
  fetchedCount += rows.length;
  fetchBatchCount += 1;
  afterId = rows.at(-1).id;
  if (fetchBatchCount % 10 === 0) console.error(`Fetched ${fetchedCount}/${expectedCount} public events`);
  if (rows.length < pageSize) break;
}

if (fetchedCount !== expectedCount) {
  throw new Error(`Remote snapshot changed or was incomplete: expected ${expectedCount}, fetched ${fetchedCount}`);
}
const finalRemoteCount = await publicCount(`${remoteUrl}/rest/v1`, remoteHeaders);
if (finalRemoteCount !== expectedCount) {
  throw new Error(`Remote public count changed during retrieval: ${expectedCount} to ${finalRemoteCount}`);
}

let insertBatchCount = 0;
for (let offset = 0; offset < publicRows.length; offset += pageSize) {
  await upsertLocal(publicRows.slice(offset, offset + pageSize));
  insertBatchCount += 1;
  if (insertBatchCount % 10 === 0) console.error(`Upserted ${Math.min(offset + pageSize, publicRows.length)}/${publicRows.length} public events`);
}

const localCount = await publicCount(localRestUrl, localHeaders);
if (localCount !== expectedCount) {
  throw new Error(`Local public count mismatch: expected ${expectedCount}, found ${localCount}`);
}

let localAfterId = null;
let comparedCount = 0;
let comparisonBatchCount = 0;
for (;;) {
  const rows = await fetchEventPage({
    baseUrl: localRestUrl,
    headers: localHeaders,
    afterId: localAfterId,
    label: 'Local',
  });
  if (rows.length === 0) break;
  for (const row of rows) {
    const sourceRow = publicRows[comparedCount];
    if (!sourceRow || row.id !== sourceRow.id) {
      throw new Error(`Local event ordering/id mismatch at row ${comparedCount}: ${row.id}`);
    }
    const localValues = comparableRow(row);
    const sourceValues = comparableRow(sourceRow);
    for (let index = 0; index < columns.length; index += 1) {
      if (JSON.stringify(localValues[index]) !== JSON.stringify(sourceValues[index])) {
        throw new Error(`Local event ${row.id} differs in public column ${columns[index]}`);
      }
    }
    comparedCount += 1;
  }
  comparisonBatchCount += 1;
  localAfterId = rows.at(-1).id;
  if (comparisonBatchCount % 10 === 0) console.error(`Compared ${comparedCount}/${publicRows.length} local events`);
  if (rows.length < pageSize) break;
}
if (comparedCount !== publicRows.length) {
  throw new Error(`Full-content comparison mismatch: expected ${publicRows.length}, compared ${comparedCount}`);
}

console.log(JSON.stringify({
  expectedCount,
  finalRemoteCount,
  fetchedCount,
  localCount,
  comparedCount,
  fetchBatchCount,
  insertBatchCount,
  comparisonBatchCount,
}, null, 2));
