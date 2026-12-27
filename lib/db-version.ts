const DB_SAVE_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local currentVersion = 0
if raw then
  local ok, decoded = pcall(cjson.decode, raw)
  if ok and decoded and decoded._version then
    currentVersion = tonumber(decoded._version) or 0
  end
end
local expectedVersion = tonumber(ARGV[1]) or 0
if currentVersion ~= expectedVersion then
  return -1
end
local nextData = cjson.decode(ARGV[2])
nextData._version = currentVersion + 1
redis.call('SET', KEYS[1], cjson.encode(nextData))
return currentVersion + 1
`;

const COLLECTION_KEYS = [
  'operators',
  'services',
  'discounts',
  'slots',
  'bookings',
  'shifts',
  'intervals',
  'portfolios',
  'off_days',
  'customer_bale_links',
];

export function normalizeDbVersion<T extends Record<string, any>>(data: T): T & { _version: number } {
  const record = data as Record<string, any>;
  const version = Number(record._version ?? 0);
  record._version = Number.isSafeInteger(version) && version >= 0 ? version : 0;

  // Older/manual Redis records may contain keyed objects instead of arrays.
  // Normalize collection fields once at the data boundary so both API routes
  // and the UI can safely use .filter(), .find(), .map(), and .some().
  for (const key of COLLECTION_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) continue;
    if (value && typeof value === 'object') {
      record[key] = Object.values(value);
    } else {
      record[key] = [];
    }
  }

  return record as T & { _version: number };
}

export async function saveVersionedDb(
  client: { eval: (...args: any[]) => Promise<any> },
  key: string,
  data: Record<string, any>
): Promise<void> {
  const expectedVersion = Number(data._version ?? 0);
  const nextVersion = expectedVersion + 1;
  const result = Number(await client.eval(
    DB_SAVE_SCRIPT,
    1,
    key,
    String(expectedVersion),
    JSON.stringify({ ...data, _version: nextVersion })
  ));
  if (result !== nextVersion) {
    throw new Error('اطلاعات هم‌زمان در بخش دیگری تغییر کرده است؛ صفحه را تازه‌سازی و دوباره تلاش کنید.');
  }
  data._version = nextVersion;
}
