import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';


const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let redisClient: Redis | null = null;

function getRedis(): Redis | null {
  if (!redisClient && redisUrl) {
    redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000 });
  }
  return redisClient;
}

async function getDb(): Promise<any> {
  const redis = getRedis();
  if (redis) {
    try {
      const value = await redis.get('alef_barber_db');
      if (value) return JSON.parse(value);
    } catch (error) {
      console.error('Bale webhook Redis read failed:', error);
    }
  }
  try {
    if (fs.existsSync(dbPath)) return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (error) {
    console.error('Bale webhook file read failed:', error);
  }
  return { bookings: [], operators: [], services: [], salon_info: {} };
}

async function saveDb(db: any): Promise<void> {
  const redis = getRedis();
  if (redis) {
    await redis.set('alef_barber_db', JSON.stringify(db));
    return;
  }
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
}


// Conversation state is stored in Redis so a server restart does not lose a booking.
async function getSession(chatId: string | number): Promise<any> {
  const redis = getRedis();
  if (!redis) return {};
  try { return JSON.parse((await redis.get(`alef_bale_session:${chatId}`)) || '{}'); }
  catch { return {}; }
}
async function setSession(chatId: string | number, value: any): Promise<void> {
  const redis = getRedis();
  if (redis) await redis.set(`alef_bale_session:${chatId}`, JSON.stringify(value), 'EX', 60 * 60 * 3);
}
async function clearSession(chatId: string | number): Promise<void> {
  const redis = getRedis();
  if (redis) await redis.del(`alef_bale_session:${chatId}`);
}
function faDays() {
  const out: any[] = [];
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(d);
    const get = (t: string) => parts.find(x => x.type === t)?.value || '';
    out.push({ date: `${get('year')}/${get('month')}/${get('day')}`, label: `${i === 0 ? 'امروز' : i === 1 ? 'فردا' : new Intl.DateTimeFormat('fa-IR-u-ca-persian',{weekday:'long'}).format(d)} ${get('day')}` });
  }
  return out;
}
function toMins(value: string) { const [h,m] = String(value || '0:0').split(':').map(Number); return h*60+m; }
function toTime(value: number) { return `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`; }
function customerBarbers(db: any) { return (db.operators || []).filter((x:any) => !['developer','owner','admin'].includes(x.role)); }
function slotList(db:any, operatorId:number, date:string, duration:number) {
  if ((db.off_days || []).some((x:any) => Number(x.operator_id)===operatorId && x.date===date)) return [];
  const op = (db.operators || []).find((x:any)=>Number(x.id)===operatorId);
  const today = faDays()[0]?.date === date;
  const minAdvance = Number(op?.min_advance_hours || 0) * 60;
  const now = new Date();
  const timeParts = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const nowMins = Number(timeParts.find((x:any)=>x.type==='hour')?.value||0)*60+Number(timeParts.find((x:any)=>x.type==='minute')?.value||0);
  const intervals = (db.intervals || []).filter((x:any)=>Number(x.operator_id)===operatorId && x.date===date);
  const bookings = (db.bookings || []).filter((x:any)=>Number(x.operator_id)===operatorId && x.date===date && !['CANCELLED','CANCELED'].includes(String(x.status || '').toUpperCase()));
  const slots:string[]=[];
  for (const interval of intervals) {
    const start=toMins(interval.start_time), end=toMins(interval.end_time);
    for(let t=start;t+duration<=end;t+=30) {
      if (today && t <= nowMins+minAdvance) continue;
      const conflict=bookings.some((b:any)=>t<toMins(b.end_time || toTime(toMins(b.start_time)+Number(b.duration||30))) && toMins(b.start_time)<t+duration);
      if(!conflict && !slots.includes(toTime(t))) slots.push(toTime(t));
    }
  }
  return slots.sort();
}
async function sendBookingMenu(token:string, chatId:any, db:any) {
  const barbers=customerBarbers(db);
  if(!barbers.length) return sendMessage(token,chatId,'فعلاً آرایشگر فعالی برای رزرو وجود ندارد.');
  return sendMessage(token,chatId,'💈 آرایشگر موردنظرت را انتخاب کن:',{inline_keyboard:barbers.map((x:any)=>[{text:x.name,callback_data:`book:barber:${x.id}`}]).concat([[{text:'لغو رزرو',callback_data:'book:cancel'}]])});
}
async function handleBookingCallback(token:string, chatId:any, db:any, data:string) {
  const session=await getSession(chatId);
  const p=data.split(':');
  if(data==='book:cancel'){await clearSession(chatId);return sendMessage(token,chatId,'رزرو لغو شد.',menuFor('customer'));}
  if(data==='book:start') return sendBookingMenu(token,chatId,db);
  if(p[1]==='barber') {
    const id=Number(p[2]); const barber=customerBarbers(db).find((x:any)=>Number(x.id)===id);
    if(!barber) return sendMessage(token,chatId,'این آرایشگر در دسترس نیست. دوباره انتخاب کن.');
    const services=(db.services||[]).filter((x:any)=>Number(x.operator_id)===id);
    const works=(db.portfolios||[]).filter((x:any)=>Number(x.operator_id)===id);
    const workText=works.length?'\n\n📸 نمونه‌کارها:\n'+works.map((x:any)=>`• ${x.title || 'نمونه‌کار'}`).join('\n'):'\n\nبرای این آرایشگر نمونه‌کاری ثبت نشده است.';
    if(!services.length) return sendMessage(token,chatId,`آرایشگر ${barber.name} هنوز خدمتی ثبت نکرده است.`);
    await setSession(chatId,{step:'services',operator_id:id,service_ids:[]});
    const rows=services.map((x:any)=>[{text:`${x.title} | ${Number(x.price||0).toLocaleString('fa-IR')} تومان | ${x.duration||30} دقیقه`,callback_data:`book:svc:${x.id}`}]);
    rows.push([{text:'تأیید خدمات انتخاب‌شده',callback_data:'book:services_done'}],[{text:'بازگشت',callback_data:'book:back'}]);
    return sendMessage(token,chatId,`💈 ${barber.name}
${workText}

✂️ خدمات موردنظرت را انتخاب کن. می‌توانی چند خدمت را انتخاب کنی؛ بعد تأیید را بزن.`,{inline_keyboard:rows});
  }
  if(p[1]==='svc') {
    if(session.step!=='services') return sendMessage(token,chatId,'ابتدا آرایشگر را انتخاب کن.');
    const id=p.slice(2).join(':'); const svc=(db.services||[]).find((x:any)=>String(x.id)===id && Number(x.operator_id)===Number(session.operator_id));
    if(!svc) return sendMessage(token,chatId,'این خدمت پیدا نشد.');
    const ids=session.service_ids||[]; session.service_ids=ids.includes(id)?ids.filter((x:string)=>x!==id):[...ids,id]; await setSession(chatId,session);
    const selected=(db.services||[]).filter((x:any)=>session.service_ids.includes(String(x.id)));
    const duration=selected.reduce((a:number,x:any)=>a+Number(x.duration||30),0), price=selected.reduce((a:number,x:any)=>a+Number(x.price||0),0);
    const all=(db.services||[]).filter((x:any)=>Number(x.operator_id)===Number(session.operator_id));
    const rows=all.map((x:any)=>[{text:`${session.service_ids.includes(String(x.id))?'☑️':'▫️'} ${x.title} | ${Number(x.price||0).toLocaleString('fa-IR')} تومان | ${x.duration||30} دقیقه`,callback_data:`book:svc:${x.id}`}]);
    rows.push([{text:'تأیید خدمات انتخاب‌شده',callback_data:'book:services_done'}],[{text:'لغو رزرو',callback_data:'book:cancel'}]);
    return sendMessage(token,chatId,`انتخاب به‌روزرسانی شد.
خدمات انتخابی: ${selected.map((x:any)=>x.title).join('، ')||'هیچ‌کدام'}
زمان کل: ${duration} دقیقه
مبلغ: ${toman(price)}

برای افزودن یا حذف خدمات روی فهرست زیر بزن:`,{inline_keyboard:rows});
  }
  if(data==='book:services_done') {
    const selected=(db.services||[]).filter((x:any)=> (session.service_ids||[]).includes(String(x.id)) && Number(x.operator_id)===Number(session.operator_id));
    if(!selected.length) return sendMessage(token,chatId,'حداقل یک خدمت انتخاب کن.');
    session.step='date'; session.duration=selected.reduce((a:number,x:any)=>a+Number(x.duration||30),0); session.amount=selected.reduce((a:number,x:any)=>a+Number(x.price||0),0); session.services=selected.map((x:any)=>x.title); await setSession(chatId,session);
    return sendMessage(token,chatId,`خدمات: ${session.services.join('، ')}
زمان موردنیاز: ${session.duration} دقیقه
مبلغ: ${toman(session.amount)}

حالا تاریخ را انتخاب کن:`,{inline_keyboard:faDays().map((x:any)=>[{text:x.label,callback_data:`book:date:${x.date}`}])});
  }
  if(p[1]==='date') {
    if(session.step!=='date') return sendMessage(token,chatId,'ابتدا خدمات را انتخاب کن.');
    const date=p.slice(2).join(':'); const valid=faDays().some((x:any)=>x.date===date);
    if(!valid) return sendMessage(token,chatId,'تاریخ انتخابی معتبر نیست.');
    const slots=slotList(db,Number(session.operator_id),date,Number(session.duration));
    if(!slots.length) return sendMessage(token,chatId,'برای این روز ساعت آزادی با مدت‌زمان خدمات انتخابی وجود ندارد. تاریخ دیگری انتخاب کن.',{inline_keyboard:faDays().map((x:any)=>[{text:x.label,callback_data:`book:date:${x.date}`}])});
    session.date=date; session.step='time'; await setSession(chatId,session);
    const rows:any[]=[]; for(let i=0;i<slots.length;i+=3) rows.push(slots.slice(i,i+3).map((t:string)=>({text:t,callback_data:`book:time:${t}`})));
    return sendMessage(token,chatId,`📆 ${date}
⏰ ساعت آزاد را انتخاب کن:`,{inline_keyboard:rows});
  }
  if(p[1]==='time') {
    if(session.step!=='time') return sendMessage(token,chatId,'ابتدا تاریخ را انتخاب کن.');
    const time=p.slice(2).join(':'); const slots=slotList(db,Number(session.operator_id),session.date,Number(session.duration));
    if(!slots.includes(time)) return sendMessage(token,chatId,'این ساعت دیگر آزاد نیست. لطفاً ساعت دیگری انتخاب کن.');
    session.start_time=time; session.step='name'; await setSession(chatId,session);
    return sendMessage(token,chatId,'نام و نام خانوادگی خود را ارسال کن:');
  }
  return sendMessage(token,chatId,'مرحله رزرو شناخته نشد. /book را دوباره بزن.');
}

function getToken(): string {
  return String(process.env.BALE_BOT_TOKEN || '').trim();
}

async function baleRequest(token: string, method: string, payload: Record<string, unknown>) {
  if (!token) throw new Error('توکن ربات بله تنظیم نشده است.');
  const response = await fetch(`https://tapi.bale.ai/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });
  const result: any = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) {
    throw new Error(result.description || `Bale API error (${response.status})`);
  }
  return result;
}

async function sendMessage(token: string, chatId: string | number, text: string, keyboard?: any) {
  return baleRequest(token, 'sendMessage', {
    chat_id: chatId,
    text,
    ...(keyboard ? { reply_markup: keyboard } : {})
  });
}

async function answerCallback(token: string, callbackId: string, text = '') {
  try {
    await baleRequest(token, 'answerCallbackQuery', { callback_query_id: callbackId, text });
  } catch (error) {
    console.error('Bale callback acknowledgement failed:', error);
  }
}

function roleOf(operator: any): 'owner' | 'admin' | 'operator' | 'customer' {
  if (!operator) return 'customer';
  if (operator.role === 'developer' || operator.role === 'owner') return 'owner';
  if (operator.role === 'admin') return 'admin';
  return 'operator';
}

function menuFor(role: string) {
  if (role === 'owner') {
    return { inline_keyboard: [
      [{ text: '📊 آمار کل سالن', callback_data: 'stats' }, { text: '📅 نوبت‌ها', callback_data: 'bookings' }],
      [{ text: '👥 پرسنل', callback_data: 'operators' }, { text: '⚙️ وضعیت سیستم', callback_data: 'system' }],
      [{ text: '🧾 خدمات و قیمت‌ها', callback_data: 'services' }, { text: '❔ راهنما', callback_data: 'help' }]
    ] };
  }
  if (role === 'admin') {
    return { inline_keyboard: [
      [{ text: '📊 آمار سالن', callback_data: 'stats' }, { text: '📅 نوبت‌ها', callback_data: 'bookings' }],
      [{ text: '👥 پرسنل', callback_data: 'operators' }, { text: '🧾 خدمات', callback_data: 'services' }],
      [{ text: '❔ راهنما', callback_data: 'help' }]
    ] };
  }
  if (role === 'operator') {
    return { inline_keyboard: [
      [{ text: '📅 نوبت‌های من', callback_data: 'my_bookings' }],
      [{ text: '📊 عملکرد من', callback_data: 'my_stats' }, { text: '🧾 خدمات من', callback_data: 'my_services' }],
      [{ text: '🖼 نمونه‌کارها', callback_data: 'my_portfolio' }, { text: '🕒 شیفت‌ها', callback_data: 'my_shifts' }],
      [{ text: '🎟 تخفیف‌های من', callback_data: 'my_discounts' }],
      [{ text: '❔ راهنما', callback_data: 'help' }]
    ] };
  }
  return { inline_keyboard: [
    [{ text: '📅 رزرو نوبت', callback_data: 'book:start' }],
    [{ text: '🧾 مشاهده خدمات و قیمت‌ها', callback_data: 'services' }],
    [{ text: '💈 مشاهده آرایشگران', callback_data: 'barbers' }],
    [{ text: '❔ راهنما', callback_data: 'customer_help' }]
  ] };
}

function toman(value: unknown) {
  return `${Number(value || 0).toLocaleString('fa-IR')} تومان`;
}

function paidBookings(db: any) {
  return (db.bookings || []).filter((booking: any) => booking.payment_status === 'PAID');
}

function statsText(db: any, operatorId?: number) {
  const bookings = paidBookings(db).filter((booking: any) =>
    operatorId === undefined || Number(booking.operator_id) === operatorId
  );
  const revenue = bookings.reduce((sum: number, booking: any) => sum + Number(booking.amount || 0), 0);
  return `📊 ${operatorId === undefined ? 'گزارش سالن' : 'گزارش عملکرد شما'}\n\n` +
    `✅ نوبت‌های پرداخت‌شده: ${bookings.length.toLocaleString('fa-IR')}\n` +
    `💰 مجموع پرداخت ثبت‌شده: ${toman(revenue)}\n` +
    `🗓 آخرین به‌روزرسانی: ${new Date().toLocaleString('fa-IR')}`;
}

function bookingsText(db: any, operatorId?: number) {
  const bookings = paidBookings(db)
    .filter((booking: any) => operatorId === undefined || Number(booking.operator_id) === operatorId)
    .slice()
    .sort((a: any, b: any) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')))
    .slice(0, 10);
  if (!bookings.length) return 'در حال حاضر نوبت پرداخت‌شده‌ای برای نمایش وجود ندارد.';
  return `📅 ${operatorId === undefined ? 'آخرین نوبت‌های سالن' : 'آخرین نوبت‌های شما'}\n\n` + bookings.map((b: any, index: number) => {
    const operator = (db.operators || []).find((item: any) => Number(item.id) === Number(b.operator_id));
    return `${index + 1}) ${b.customer_name || 'مشتری'}\n` +
      `💈 ${operator?.name || b.operator_name || 'آرایشگر'}\n` +
      `📆 ${b.date || '-'} | ⏰ ${b.start_time || '-'}\n` +
      `✂️ ${(b.services || []).join('، ') || '-'}\n` +
      `💰 ${toman(b.amount)} | کد: ${b.ref_id || b.id || '-'}`;
  }).join('\n\n');
}

function servicesText(db: any, operatorId?: number) {
  const services = (db.services || []).filter((service: any) =>
    operatorId === undefined || Number(service.operator_id) === operatorId
  );
  if (!services.length) return 'هنوز خدمتی ثبت نشده است.';
  return '🧾 فهرست خدمات\n\n' + services.map((service: any, index: number) => {
    const operator = (db.operators || []).find((item: any) => Number(item.id) === Number(service.operator_id));
    return `${index + 1}) ${service.title}\n💈 ${operator?.name || 'آرایشگر'} | ⏱ ${service.duration || '-'} دقیقه\n💰 ${toman(service.price)}`;
  }).join('\n\n');
}

async function handleAction(db: any, token: string, chatId: string | number, role: string, operator: any, action: string) {
  const isManager = role === 'owner' || role === 'admin';
  switch (action) {
    case 'menu':
      return sendMessage(token, chatId, 'منوی اصلی ربات سالن الف:', menuFor(role));
    case 'stats':
      if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی به گزارش کل سالن ندارید.');
      return sendMessage(token, chatId, statsText(db));
    case 'bookings':
      if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی به نوبت‌های سایر پرسنل ندارید.');
      return sendMessage(token, chatId, bookingsText(db));
    case 'my_bookings':
      if (role !== 'operator' || !operator) return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
      return sendMessage(token, chatId, bookingsText(db, Number(operator.id)));
    case 'my_stats':
      if (role !== 'operator' || !operator) return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
      return sendMessage(token, chatId, statsText(db, Number(operator.id)));
    case 'operators': {
      if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی به فهرست پرسنل ندارید.');
      const people = (db.operators || []).filter((item: any) => item.role !== 'developer' && item.role !== 'owner');
      const body = people.length ? people.map((item: any, index: number) =>
        `${index + 1}) ${item.name}\nشناسه: ${item.username || item.id}\nنقش: ${item.role === 'admin' ? 'ادمین' : 'اپراتور'}\nوضعیت اتصال بله: ${item.bale_chat_id ? 'متصل' : 'متصل نشده'}`
      ).join('\n\n') : 'پرسنلی ثبت نشده است.';
      return sendMessage(token, chatId, `👥 فهرست پرسنل\n\n${body}`);
    }
    case 'services':
      return sendMessage(token, chatId, servicesText(db));
    case 'my_services':
      if (role !== 'operator' || !operator) return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
      return sendMessage(token, chatId, servicesText(db, Number(operator.id)));
    case 'barbers': {
      const people = (db.operators || []).filter((item: any) => item.role !== 'developer' && item.role !== 'owner' && item.role !== 'admin');
      return sendMessage(token, chatId, people.length ? '💈 آرایشگران سالن\n\n' + people.map((item: any) => `• ${item.name}`).join('\n') : 'آرایشگری ثبت نشده است.');
    }
    case 'my_portfolio': {
      if(role!=='operator' || !operator) return sendMessage(token,chatId,'این بخش مخصوص اپراتورهاست.');
      const items=(db.portfolios||[]).filter((x:any)=>Number(x.operator_id)===Number(operator.id));
      return sendMessage(token,chatId,items.length?'🖼 نمونه‌کارهای شما:\n'+items.map((x:any)=>`• ${x.title||'بدون عنوان'} | شناسه: ${x.id}`).join('\n'):'هنوز نمونه‌کاری ثبت نکرده‌اید. افزودن تصویر از طریق پنل سایت انجام می‌شود.');
    }
    case 'my_shifts': {
      if(role!=='operator' || !operator) return sendMessage(token,chatId,'این بخش مخصوص اپراتورهاست.');
      const items=(db.intervals||[]).filter((x:any)=>Number(x.operator_id)===Number(operator.id));
      return sendMessage(token,chatId,items.length?'🕒 شیفت‌های شما:\n'+items.map((x:any)=>`${x.date}: ${x.start_time} تا ${x.end_time}`).join('\n'):'شیفتی ثبت نشده است.');
    }
    case 'my_discounts': {
      if(role!=='operator' || !operator) return sendMessage(token,chatId,'این بخش مخصوص اپراتورهاست.');
      const items=(db.discounts||[]).filter((x:any)=>Number(x.operator_id)===Number(operator.id));
      return sendMessage(token,chatId,items.length?'🎟 تخفیف‌های شما:\n'+items.map((x:any)=>`${x.code} | ${x.type==='fixed'?'مبلغ ثابت':'درصدی'} ${x.value} | ${x.active===false?'غیرفعال':'فعال'}`).join('\n'):'تخفیفی ثبت نشده است.');
    }
    case 'system':
      if (role !== 'owner') return sendMessage(token, chatId, '⛔ این بخش فقط در دسترس مدیر کل است.');
      return sendMessage(token, chatId,
        `⚙️ وضعیت اتصال\n\nذخیره‌سازی: ${redisUrl ? 'Redis تنظیم شده' : 'فایل محلی'}\nتوکن ربات: ${token ? 'تنظیم شده' : 'تنظیم نشده'}\nتعداد پرسنل: ${(db.operators || []).length}\nتعداد خدمات: ${(db.services || []).length}`
      );
    case 'help':
      return sendMessage(token, chatId, 'راهنما: /menu منو | /book رزرو مشتری | /myservices خدمات اپراتور | /addservice عنوان|مدت‌زمان|قیمت | /addshift تاریخ|شروع|پایان | /offday تاریخ | /myshifts شیفت‌ها. برای بازگشت /menu را بفرستید.');
    case 'customer_help':
      return sendMessage(token, chatId, 'برای شروع، خدمات و آرایشگران را از منوی ربات ببینید. رزرو و پرداخت آنلاین مشتری در مرحله بعد به ربات اضافه می‌شود.');
    default:
      return sendMessage(token, chatId, 'این درخواست شناخته نشد. دستور /menu را بفرستید.', menuFor(role));
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, service: 'alef-bale-webhook' });
}

export async function POST(request: Request) {
  try {
    const expectedSecret = String(process.env.BALE_WEBHOOK_SECRET || '').trim();
    if (!expectedSecret) {
      return NextResponse.json({ ok: false, error: 'Webhook secret is not configured.' }, { status: 503 });
    }
    const suppliedSecret = request.headers.get('x-bot-api-secret-token');
    if (suppliedSecret !== expectedSecret) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }

    const update: any = await request.json();
    const db = await getDb();
    const token = getToken();
    if (!token) return NextResponse.json({ ok: true, ignored: 'bot token missing' });

    const message = update.message || update.edited_message;
    const callback = update.callback_query;
    const chatId = message?.chat?.id ?? callback?.message?.chat?.id;
    const senderId = message?.from?.id ?? callback?.from?.id;
    if (chatId === undefined || senderId === undefined) return NextResponse.json({ ok: true });

    const chatType = message?.chat?.type ?? callback?.message?.chat?.type;
    if (chatType && chatType !== 'private') return NextResponse.json({ ok: true });

    const sender = String(chatId);
    const ownerChatId = String(process.env.BALE_OWNER_CHAT_ID || '').trim();
    const linkedOperator = (db.operators || []).find((item: any) => String(item.bale_chat_id || '').trim() === sender);
    const isOwner = Boolean(ownerChatId && ownerChatId === sender) || roleOf(linkedOperator) === 'owner';
    const role = isOwner ? 'owner' : roleOf(linkedOperator);
    const operator = isOwner && !linkedOperator ? null : linkedOperator;

    if (callback) {
      await answerCallback(token, String(callback.id));
      const callbackData=String(callback.data || 'menu');
      if(callbackData.startsWith('book:')) await handleBookingCallback(token,chatId,db,callbackData);
      else await handleAction(db, token, chatId, role, operator, callbackData);
      return NextResponse.json({ ok: true });
    }

    const text = String(message?.text || '').trim();
    if (!text) return NextResponse.json({ ok: true });

    const session = await getSession(chatId);
    if (session.step === 'name' && text && !text.startsWith('/')) {
      session.customer_name=text.slice(0,100); session.step='phone'; await setSession(chatId,session);
      await sendMessage(token,chatId,'شماره تلفن همراه خود را ارسال کن (مثلاً 09123456789):');
      return NextResponse.json({ok:true});
    }
    if (session.step === 'phone' && text && !text.startsWith('/')) {
      const phone=text.replace(/[\s-]/g,'');
      if(!/^09\d{9}$/.test(phone)){await sendMessage(token,chatId,'شماره همراه معتبر نیست. شماره را با 09 وارد کن:');return NextResponse.json({ok:true});}
      const latest=await getDb();
      const services=(latest.services||[]).filter((x:any)=>(session.service_ids||[]).includes(String(x.id)) && Number(x.operator_id)===Number(session.operator_id));
      const duration=services.reduce((a:number,x:any)=>a+Number(x.duration||30),0), amount=services.reduce((a:number,x:any)=>a+Number(x.price||0),0);
      const slots=slotList(latest,Number(session.operator_id),session.date,duration);
      if(!slots.includes(session.start_time)){await clearSession(chatId);await sendMessage(token,chatId,'متأسفانه این ساعت در همین فاصله رزرو شده است. لطفاً رزرو را از ابتدا انجام بده.',menuFor('customer'));return NextResponse.json({ok:true});}
      const operator=(latest.operators||[]).find((x:any)=>Number(x.id)===Number(session.operator_id));
      const bookingId=`bale_${Date.now()}_${Math.floor(Math.random()*10000)}`;
      const end=toTime(toMins(session.start_time)+duration);
      const booking:any={id:bookingId,operator_id:Number(session.operator_id),operator_name:operator?.name||'آرایشگر',date:session.date,start_time:session.start_time,end_time:end,duration,customer_name:session.customer_name,customer_phone:phone,services:services.map((x:any)=>x.title),amount,payment_status:'PENDING_PAYMENT',notification_status:'none',created_at:new Date().toISOString(),source:'bale'};
      latest.bookings=latest.bookings||[]; latest.bookings.unshift(booking); await saveDb(latest);
      const apiKey=process.env.TCART_API_KEY||latest.salon_info?.tcart_api_key||'';
      if(!apiKey){await clearSession(chatId);await sendMessage(token,chatId,`نوبت موقت ثبت شد، اما درگاه پرداخت تنظیم نشده است. کد پیگیری: ${bookingId}
لطفاً با سالن تماس بگیر.`);return NextResponse.json({ok:true});}
      try {
        const host=request.headers.get('host')||'alef-barber.onrender.com';
        const invoice=await fetch('https://tcartt.com/api/v1/invoices',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${apiKey}`,'Accept':'application/json'},body:JSON.stringify({amount_toman:amount,title:`رزرو نوبت سالن الف - ${operator?.name||''}`,external_order_id:bookingId,buyer_ref:phone,return_url:`https://${host}/?payment_status=success&booking_id=${bookingId}`,callback_url:`https://${host}/api/payment`,expires_minutes:5})});
        const result:any=await invoice.json();
        if(!invoice.ok||!result?.payment_url){throw new Error(result?.error||'صدور لینک پرداخت ناموفق بود.');}
        booking.ref_id=result.tracking_code; await saveDb(latest); await clearSession(chatId);
        await sendMessage(token,chatId,`✅ اطلاعات نوبت آماده شد
💈 ${operator?.name||'آرایشگر'}
📆 ${booking.date} | ⏰ ${booking.start_time} تا ${booking.end_time}
✂️ ${booking.services.join('، ')}
💰 ${toman(amount)}

برای پرداخت از لینک زیر استفاده کن:
${result.payment_url}

نوبت پس از تأیید پرداخت نهایی می‌شود.`);
      } catch(e:any) { await clearSession(chatId); await sendMessage(token,chatId,`ثبت لینک پرداخت با خطا مواجه شد: ${e.message||'خطای نامشخص'}
کد نوبت: ${bookingId}`); }
      return NextResponse.json({ok:true});
    }

    if (text.startsWith('/start')) {
      const greeting = role === 'customer'
        ? 'به ربات سالن پیرایش الف خوش آمدید. برای استفاده از امکانات مدیریتی، حساب پرسنلی باید از طریق پنل سایت به شناسه بله شما متصل شود.'
        : `سلام ${operator?.name || 'مدیر'} عزیز. حساب شما با نقش «${role === 'owner' ? 'مدیر کل' : role === 'admin' ? 'ادمین' : 'اپراتور'}» شناسایی شد.`;
      await sendMessage(token, chatId, greeting, menuFor(role));
      return NextResponse.json({ ok: true });
    }

    if (text === '/id' || text === '/myid') {
      await sendMessage(token, chatId, `شناسه چت بله شما:\n\`${sender}\`\n\nاین شناسه را فقط در پروفایل خودتان در پنل سالن ثبت کنید.`);
      return NextResponse.json({ ok: true });
    }

    if (text === '/book') { await sendBookingMenu(token,chatId,db); return NextResponse.json({ok:true}); }
    if (text === '/myservices' && role === 'operator' && operator) { await sendMessage(token,chatId,servicesText(db,Number(operator.id))); return NextResponse.json({ok:true}); }
    if (text.startsWith('/addservice ') && role === 'operator' && operator) {
      const parts=text.slice(12).split('|').map((x:string)=>x.trim());
      if(parts.length!==3 || !parts[0] || !/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2])) { await sendMessage(token,chatId,'فرمت: /addservice عنوان|مدت‌زمان-دقیقه|قیمت-تومان'); return NextResponse.json({ok:true}); }
      db.services=db.services||[]; const service={id:`srv_${Date.now()}`,operator_id:Number(operator.id),title:parts[0],duration:Number(parts[1]),price:Number(parts[2])}; db.services.push(service); await saveDb(db); await sendMessage(token,chatId,`✅ خدمت «${service.title}» ثبت شد.`); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/addshift ') && role === 'operator' && operator) {
      const parts=text.slice(10).split('|').map((x:string)=>x.trim());
      if(parts.length!==3 || !/^\d{4}\/\d{2}\/\d{2}$/.test(parts[0]) || !/^\d{2}:\d{2}$/.test(parts[1]) || !/^\d{2}:\d{2}$/.test(parts[2]) || toMins(parts[1])>=toMins(parts[2])) { await sendMessage(token,chatId,'فرمت: /addshift تاریخ-شمسی|ساعت-شروع|ساعت-پایان\nمثال: /addshift 1405/09/21|09:00|18:00'); return NextResponse.json({ok:true}); }
      db.intervals=db.intervals||[]; db.intervals.push({id:`int_${Date.now()}`,operator_id:Number(operator.id),date:parts[0],start_time:parts[1],end_time:parts[2]}); await saveDb(db); await sendMessage(token,chatId,'✅ شیفت ثبت شد.'); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/offday ') && role === 'operator' && operator) {
      const date=text.slice(8).trim(); if(!/^\d{4}\/\d{2}\/\d{2}$/.test(date)){await sendMessage(token,chatId,'فرمت: /offday 1405/09/21');return NextResponse.json({ok:true});}
      db.off_days=db.off_days||[]; if(!db.off_days.some((x:any)=>Number(x.operator_id)===Number(operator.id)&&x.date===date)) db.off_days.push({id:`off_${Date.now()}`,operator_id:Number(operator.id),date}); await saveDb(db); await sendMessage(token,chatId,`✅ ${date} به‌عنوان روز تعطیل ثبت شد.`); return NextResponse.json({ok:true});
    }
    if (text === '/myshifts' && role === 'operator' && operator) {
      const rows=(db.intervals||[]).filter((x:any)=>Number(x.operator_id)===Number(operator.id)); await sendMessage(token,chatId,rows.length?'🕒 شیفت‌های ثبت‌شده:\n'+rows.map((x:any)=>`${x.date}: ${x.start_time} تا ${x.end_time}`).join('\n'):'شیفتی ثبت نشده است.'); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/adddiscount ') && role === 'operator' && operator) {
      const parts=text.slice(13).split('|').map((x:string)=>x.trim());
      if(parts.length!==3 || !/^[A-Za-z0-9_-]{3,24}$/.test(parts[0]) || !['percent','fixed'].includes(parts[1]) || !/^\d+$/.test(parts[2])) { await sendMessage(token,chatId,'فرمت: /adddiscount کد|percent یا fixed|مقدار'); return NextResponse.json({ok:true}); }
      db.discounts=db.discounts||[]; db.discounts=db.discounts.filter((x:any)=>x.code!==parts[0]); db.discounts.push({code:parts[0].toUpperCase(),operator_id:Number(operator.id),type:parts[1],value:Number(parts[2]),usage_count:0,active:true}); await saveDb(db); await sendMessage(token,chatId,'✅ کد تخفیف ثبت شد.'); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/deldiscount ') && role === 'operator' && operator) {
      const code=text.slice(13).trim().toUpperCase(); db.discounts=(db.discounts||[]).filter((x:any)=>!(x.code===code && Number(x.operator_id)===Number(operator.id))); await saveDb(db); await sendMessage(token,chatId,'در صورت وجود، کد تخفیف شما حذف شد.'); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/addoperator ') && (role==='owner' || role==='admin')) {
      const parts=text.slice(13).split('|').map((x:string)=>x.trim());
      if(parts.length!==3 || !parts[0] || !/^[a-zA-Z0-9_]{3,30}$/.test(parts[1]) || !/^09\d{9}$/.test(parts[2])) { await sendMessage(token,chatId,'فرمت: /addoperator نام|نام‌کاربری|موبایل'); return NextResponse.json({ok:true}); }
      if((db.operators||[]).some((x:any)=>String(x.username).toLowerCase()===parts[1].toLowerCase())) { await sendMessage(token,chatId,'این نام‌کاربری قبلاً ثبت شده است.'); return NextResponse.json({ok:true}); }
      const id=Math.max(0,...(db.operators||[]).map((x:any)=>Number(x.id)||0))+1; const password=Math.random().toString(36).slice(2,10);
      db.operators=db.operators||[]; db.operators.push({id,name:parts[0],username:parts[1],password,phone:parts[2],role:'barber',min_advance_hours:0,bale_chat_id:''}); await saveDb(db); await sendMessage(token,chatId,`✅ اپراتور اضافه شد.\nنام: ${parts[0]}\nنام‌کاربری: ${parts[1]}\nرمز موقت: ${password}\nشناسه: ${id}`); return NextResponse.json({ok:true});
    }
    if (text.startsWith('/deloperator ') && (role==='owner' || role==='admin')) {
      const username=text.slice(13).trim().toLowerCase(); const target=(db.operators||[]).find((x:any)=>String(x.username||'').toLowerCase()===username && !['developer','owner'].includes(x.role));
      if(!target){await sendMessage(token,chatId,'اپراتور موردنظر پیدا نشد.');return NextResponse.json({ok:true});}
      db.operators=db.operators.filter((x:any)=>Number(x.id)!==Number(target.id)); await saveDb(db); await sendMessage(token,chatId,`اپراتور ${target.name} حذف شد.`); return NextResponse.json({ok:true});
    }
    if (text === '/menu') {
      await handleAction(db, token, chatId, role, operator, 'menu');
      return NextResponse.json({ ok: true });
    }

    if (text === '/help') {
      await handleAction(db, token, chatId, role, operator, 'help');
      return NextResponse.json({ ok: true });
    }

    if (text === '/stats' || text === '/bookings' || text === '/services') {
      const action = text.slice(1);
      await handleAction(db, token, chatId, role, operator, action);
      return NextResponse.json({ ok: true });
    }

    // نقش‌دهی فقط توسط مدیر کل و فقط به حساب‌های شناخته‌شده؛ دستور: /setrole username admin|barber
    if (text.startsWith('/setrole ')) {
      if (role !== 'owner') {
        await sendMessage(token, chatId, '⛔ فقط مدیر کل اجازه تغییر نقش پرسنل را دارد.');
        return NextResponse.json({ ok: true });
      }
      const [, username, nextRole] = text.split(/\s+/);
      const target = (db.operators || []).find((item: any) => String(item.username || '').toLowerCase() === String(username || '').toLowerCase());
      if (!target || !['admin', 'barber', 'operator'].includes(String(nextRole))) {
        await sendMessage(token, chatId, 'فرمت صحیح: /setrole username admin یا /setrole username barber');
        return NextResponse.json({ ok: true });
      }
      if (target.role === 'developer' || target.role === 'owner') {
        await sendMessage(token, chatId, 'نقش مدیر کل از این مسیر قابل تغییر نیست.');
        return NextResponse.json({ ok: true });
      }
      target.role = nextRole === 'admin' ? 'admin' : 'barber';
      await saveDb(db);
      await sendMessage(token, chatId, `✅ نقش ${target.name} به ${target.role === 'admin' ? 'ادمین' : 'اپراتور'} تغییر کرد.`);
      return NextResponse.json({ ok: true });
    }

    await sendMessage(token, chatId, 'برای مشاهده امکانات، /menu را بفرستید.', menuFor(role));
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Bale webhook error:', error);
    // پاسخ موفق به وبهوک مانع تکرار بی‌پایان یک آپدیت خراب می‌شود.
    return NextResponse.json({ ok: true });
  }
}
