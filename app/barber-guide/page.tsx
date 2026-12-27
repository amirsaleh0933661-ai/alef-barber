"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  ArrowLeft, ArrowUpLeft, CalendarDays, ChevronDown, MessageCircle,
  ShieldCheck, Smartphone, UserRound, Bell, Scissors, HelpCircle,
  ExternalLink, Copy, LockKeyhole, ClipboardList, Sparkles, Clock,
  Wallet, Image as ImageIcon, Tag, Palette, CheckCircle2, Circle,
  RefreshCw, CalendarOff, ListChecks, Info, Phone, Settings2
} from "lucide-react";

const quickTasks = [
  "ورود با حساب اختصاصی خودم",
  "بررسی نوبت‌های امروز و فردا",
  "ثبت شناسه چت بله و ذخیره تنظیمات",
  "بررسی شیفت‌ها و روزهای تعطیل",
  "تکمیل اطلاعات و تنظیمات شخصی",
];

const sections = [
  { id: "start", label: "شروع سریع", icon: Sparkles },
  { id: "appointments", label: "مدیریت نوبت‌ها", icon: CalendarDays },
  { id: "schedule", label: "شیفت و مرخصی", icon: Clock },
  { id: "profile", label: "پروفایل و تنظیمات", icon: Settings2 },
  { id: "bale", label: "اتصال بله", icon: MessageCircle },
  { id: "tools", label: "امکانات تکمیلی", icon: ListChecks },
  { id: "faq", label: "سؤالات متداول", icon: HelpCircle },
];

const faqs = [
  ["نام کاربری و رمز عبور را از کجا بگیرم؟", "مدیریت سالن برای هر آرایشگر حساب جداگانه ایجاد می‌کند. اطلاعات ورود را خصوصی دریافت کنید و در اختیار شخص دیگری قرار ندهید. اگر رمز را فراموش کردید، از مدیریت درخواست راهنمایی کنید."],
  ["چرا نوبتی در فهرست من دیده نمی‌شود؟", "ابتدا تاریخ انتخاب‌شده را بررسی و فهرست را تازه‌سازی کنید. مطمئن شوید با حساب آرایشگر درست وارد شده‌اید. اگر همچنان نوبت نمایش داده نمی‌شود، موضوع را با مدیریت مطرح کنید."],
  ["آیا ثبت رزرو یعنی مشتری پرداخت کرده است؟", "خیر؛ رزرو و پرداخت دو موضوع جدا هستند. رسید یا تصویر ارسالی مشتری به‌تنهایی تأیید پرداخت نیست. فقط وضعیت پرداختی را معتبر بدانید که سامانه پس از تأیید سرور نمایش می‌دهد."],
  ["چرا پیام بله برایم ارسال نمی‌شود؟", "ربات رسمی سالن را از لینک مدیریت باز کنید و Start را بزنید. سپس شناسه عددی چت خود را از مدیریت بگیرید، در قسمت «چت آیدی بله» وارد و ذخیره کنید. اگر مشکل باقی ماند، از مدیریت بخواهید اتصال و ارسال اعلان را بررسی کند."],
  ["شناسه عددی بله را از کجا پیدا کنم؟", "بعد از Start کردن ربات، به مدیریت اطلاع دهید تا شناسه چت مربوط به حساب شما را از پیام دریافتی ربات بررسی و اعلام کند. شناسه را حدس نزنید و شناسه شخص دیگری را وارد نکنید."],
  ["چطور روزی را مرخصی ثبت کنم؟", "در پنل شخصی، بخش تقویم و انتخاب تاریخ را باز کنید. تاریخ موردنظر را انتخاب و دکمه تعطیل‌کردن آن روز را بزنید. برای بازگرداندن روز کاری، همان دکمه را دوباره انتخاب کنید. در صورت وجود نوبت، قبل از تغییر با مدیریت هماهنگ کنید."],
  ["چطور ساعت کاری خودم را مشخص کنم؟", "در بخش شیفت کاری، ساعت شروع و پایان را انتخاب و ذخیره کنید. شیفت‌های ثبت‌شده همان تاریخ در پایین فرم دیده می‌شوند و امکان حذف شیفت نیز وجود دارد."],
  ["آیا می‌توانم قیمت و خدمات را تغییر بدهم؟", "اگر این امکان برای حساب شما فعال باشد، در قسمت خدمات اختصاصی می‌توانید عنوان، مدت و قیمت خدمت را ثبت کنید یا خدمات خود را مدیریت کنید. تغییرات را مطابق توافق سالن انجام دهید."],
  ["چطور نمونه‌کار اضافه کنم؟", "عنوان نمونه‌کار را بنویسید، تصویر را از گوشی یا رایانه انتخاب کنید و پس از پایان بهینه‌سازی تصویر، گزینه آپلود را بزنید. فقط تصاویری را بارگذاری کنید که اجازه انتشار آن‌ها را دارید."],
  ["اگر اشتباهاً نوبتی را لغو کردم چه کنم؟", "لغو نوبت را اقدامی مهم در نظر بگیرید. بلافاصله با مدیریت تماس بگیرید و شناسه یا مشخصات نوبت را اعلام کنید؛ از ثبت نوبت جایگزین بدون هماهنگی خودداری کنید."],
  ["آیا همه امکانات برای همه حساب‌ها یکسان است؟", "خیر؛ بخش‌هایی از پنل بر اساس نقش و دسترسی حساب نمایش داده می‌شود. اگر گزینه‌ای را نمی‌بینید، ممکن است برای نقش شما فعال نباشد."],
];

function GuideCard({ icon: Icon, title, children }: { icon: any; title: string; children: React.ReactNode }) {
  return (
    <article className="rounded-2xl border border-white/10 bg-[#111824]/90 p-5 shadow-lg shadow-black/10">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-amber-200/15 bg-amber-200/10 text-amber-200">
          <Icon size={19} />
        </div>
        <h3 className="font-black text-sm sm:text-base">{title}</h3>
      </div>
      <div className="mt-3 text-xs leading-7 text-slate-400 sm:text-sm">{children}</div>
    </article>
  );
}

export default function BarberGuidePage() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [checked, setChecked] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const progress = useMemo(() => Math.round((checked.length / quickTasks.length) * 100), [checked]);

  async function copyPanelLink() {
    try {
      await navigator.clipboard.writeText("https://alef-barber.vercel.app/operator");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  function toggleTask(task: string) {
    setChecked((current) => current.includes(task) ? current.filter((item) => item !== task) : [...current, task]);
  }

  return (
    <main dir="rtl" className="min-h-screen overflow-hidden bg-[#080b12] text-white">
      <div className="pointer-events-none fixed inset-0 opacity-60" aria-hidden="true">
        <div className="absolute -top-40 right-[-8rem] h-96 w-96 rounded-full bg-amber-500/10 blur-[100px]" />
        <div className="absolute top-[38rem] left-[-10rem] h-96 w-96 rounded-full bg-cyan-500/10 blur-[110px]" />
        <div className="absolute inset-0 bg-[radial-gradient(#ffffff0c_1px,transparent_1px)] [background-size:24px_24px]" />
      </div>

      <div className="relative mx-auto max-w-6xl px-4 pb-16 pt-5 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-3" aria-label="صفحه اصلی سالن">
            <div className="grid h-11 w-11 place-items-center rounded-2xl border border-amber-300/25 bg-amber-300/10 text-amber-200"><Scissors size={21} /></div>
            <div>
              <div className="text-sm font-black tracking-wide">سالن پیرایش الف</div>
              <div className="mt-1 text-[10px] text-slate-400">مرکز آموزش و راهنمای همکاران</div>
            </div>
          </Link>
          <Link href="/operator" className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2.5 text-xs font-bold text-slate-200 transition hover:border-amber-300/40 hover:text-amber-200">
            ورود به پنل <ArrowLeft size={15} />
          </Link>
        </header>

        <section className="relative mt-8 overflow-hidden rounded-[2rem] border border-amber-200/15 bg-gradient-to-br from-[#292318] via-[#111722] to-[#0d1420] p-6 shadow-2xl shadow-black/30 sm:p-10 lg:p-12">
          <div className="absolute -left-10 -top-16 h-64 w-64 rounded-full border border-amber-200/10" />
          <div className="absolute -left-2 -top-8 h-48 w-48 rounded-full border border-amber-200/10" />
          <div className="relative grid gap-8 lg:grid-cols-[1fr_auto] lg:items-end">
            <div className="max-w-3xl">
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-200/20 bg-amber-200/10 px-3 py-1.5 text-[11px] font-bold text-amber-200">
                <Sparkles size={14} /> راهنمای جامع آرایشگران
              </div>
              <h1 className="mt-5 text-3xl font-black leading-[1.55] sm:text-5xl">پنل آرایشگری را حرفه‌ای و بدون سردرگمی مدیریت کنید.</h1>
              <p className="mt-4 max-w-2xl text-sm leading-8 text-slate-300 sm:text-base">
                از ورود و بررسی نوبت‌ها تا تنظیم شیفت، مرخصی، خدمات، نمونه‌کار و اتصال پیام‌رسان بله؛ همه مراحل را قدم‌به‌قدم یاد بگیرید.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link href="/operator" className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-300 px-5 py-3 text-sm font-black text-[#17130b] shadow-lg shadow-amber-500/15 transition hover:bg-amber-200">
                  ورود به پنل آرایشگر <ArrowLeft size={17} />
                </Link>
                <a href="#start" className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-5 py-3 text-sm font-bold text-white transition hover:bg-white/10">
                  شروع آموزش <ArrowUpLeft size={17} />
                </a>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 lg:w-64">
              <div className="rounded-2xl border border-white/10 bg-black/20 p-4"><CalendarDays className="text-amber-200" size={21} /><div className="mt-3 text-xs font-extrabold">نوبت‌ها</div><div className="mt-1 text-[10px] leading-5 text-slate-400">بررسی برنامه روزانه</div></div>
              <div className="rounded-2xl border border-white/10 bg-black/20 p-4"><Clock className="text-amber-200" size={21} /><div className="mt-3 text-xs font-extrabold">برنامه کاری</div><div className="mt-1 text-[10px] leading-5 text-slate-400">شیفت و روزهای تعطیل</div></div>
              <div className="rounded-2xl border border-white/10 bg-black/20 p-4"><MessageCircle className="text-amber-200" size={21} /><div className="mt-3 text-xs font-extrabold">اعلان بله</div><div className="mt-1 text-[10px] leading-5 text-slate-400">اتصال حساب شخصی</div></div>
              <div className="rounded-2xl border border-white/10 bg-black/20 p-4"><ImageIcon className="text-amber-200" size={21} /><div className="mt-3 text-xs font-extrabold">نمونه‌کار</div><div className="mt-1 text-[10px] leading-5 text-slate-400">نمایش مهارت‌ها</div></div>
            </div>
          </div>
        </section>

        <div className="mt-6 grid gap-5 lg:grid-cols-[250px_1fr]">
          <aside className="h-fit rounded-2xl border border-white/10 bg-[#101722]/90 p-4 lg:sticky lg:top-5">
            <div className="mb-3 text-[11px] font-black text-slate-400">دسترسی سریع به آموزش‌ها</div>
            <nav className="grid grid-cols-2 gap-2 lg:grid-cols-1">
              {sections.map(({ id, label, icon: Icon }) => (
                <a key={id} href={\`#\${id}\`} className="flex items-center gap-2 rounded-xl border border-white/5 bg-white/[0.025] px-3 py-2.5 text-[11px] font-bold text-slate-300 transition hover:border-amber-200/20 hover:bg-amber-200/5 hover:text-amber-100">
                  <Icon size={15} className="text-amber-200" />{label}
                </a>
              ))}
            </nav>
            <div className="mt-4 rounded-xl border border-amber-200/10 bg-amber-200/[0.05] p-3">
              <div className="flex items-center gap-2 text-xs font-black text-amber-100"><Info size={15} /> نکته مهم</div>
              <p className="mt-2 text-[10px] leading-6 text-slate-400">نام گزینه‌ها ممکن است با توجه به سطح دسترسی حساب شما کمی متفاوت باشد. اگر گزینه‌ای را نمی‌بینید، از مدیریت راهنمایی بگیرید.</p>
            </div>
          </aside>

          <div className="min-w-0 space-y-10">
            <section id="start" className="scroll-mt-6">
              <div className="mb-4">
                <div className="text-[11px] font-bold text-amber-200">۰۱ · شروع همکاری</div>
                <h2 className="mt-2 text-2xl font-black">اولین ورود؛ این پنج کار را انجام دهید</h2>
                <p className="mt-2 text-xs leading-7 text-slate-400">این چک‌لیست برای شروع کار است. موارد انجام‌شده را علامت بزنید تا چیزی از قلم نیفتد.</p>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#111824]/90 p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div className="text-xs font-black">پیشرفت راه‌اندازی حساب</div>
                  <div className="font-mono text-xs font-black text-amber-200">{progress.toLocaleString("fa-IR")}٪</div>
                </div>
                <div className="mb-4 h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-gradient-to-l from-amber-200 to-amber-500 transition-all" style={{ width: \`\${progress}%\` }} /></div>
                <div className="space-y-2">
                  {quickTasks.map((task) => {
                    const done = checked.includes(task);
                    return <button key={task} type="button" onClick={() => toggleTask(task)} className={\`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-right text-xs transition \${done ? "border-emerald-300/20 bg-emerald-300/[0.06] text-emerald-100" : "border-white/10 bg-black/10 text-slate-300 hover:border-amber-200/20"}\`}>
                      {done ? <CheckCircle2 size={18} className="shrink-0 text-emerald-300" /> : <Circle size={18} className="shrink-0 text-slate-500" />}
                      <span>{task}</span>
                    </button>;
                  })}
                </div>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <GuideCard icon={LockKeyhole} title="ورود امن به پنل">
                  از دکمه ورود استفاده کنید و نام کاربری و رمز اختصاصی خود را وارد کنید. حساب مدیر کل یا همکار دیگر را استفاده نکنید. پس از پایان کار، مخصوصاً روی دستگاه مشترک، از حساب خارج شوید.
                </GuideCard>
                <GuideCard icon={UserRound} title="شناخت حساب شخصی">
                  پس از ورود، بخش مربوط به پروفایل یا کارتابل خود را باز کنید. آمار، نوبت‌ها، خدمات و تنظیماتی را که برای حساب شما فعال است از همان بخش پیگیری کنید.
                </GuideCard>
              </div>
            </section>

            <section id="appointments" className="scroll-mt-6">
              <div className="mb-4"><div className="text-[11px] font-bold text-amber-200">۰۲ · برنامه روزانه</div><h2 className="mt-2 text-2xl font-black">مدیریت نوبت‌ها و مراجعه‌کنندگان</h2></div>
              <div className="grid gap-3 md:grid-cols-2">
                <GuideCard icon={CalendarDays} title="مشاهده نوبت‌های هر روز">
                  در بخش «مراجعین من» تاریخ موردنظر را از تقویم انتخاب کنید. برنامه روز انتخاب‌شده، ساعت شروع و پایان، نام مشتری، شماره تماس، خدمات و مبلغ ثبت‌شده را بررسی کنید. برای دریافت آخرین اطلاعات، دکمه تازه‌سازی را بزنید.
                </GuideCard>
                <GuideCard icon={ClipboardList} title="قبل از هر نوبت چه چیزهایی را بررسی کنم؟">
                  تاریخ و ساعت، نام و شماره تماس مشتری، خدمات انتخاب‌شده و مدت زمان لازم را بررسی کنید. اگر اطلاعات ناقص یا متناقض بود، پیش از وعده‌دادن به مشتری با مدیریت هماهنگ کنید.
                </GuideCard>
                <GuideCard icon={Phone} title="ارتباط با مشتری">
                  در صورت نمایش شماره تماس، می‌توانید با انتخاب آن از تلفن دستگاه تماس بگیرید. اطلاعات مشتری را فقط برای هماهنگی همان نوبت استفاده کنید و در اختیار دیگران قرار ندهید.
                </GuideCard>
                <GuideCard icon={ShieldCheck} title="تفاوت رزرو و پرداخت">
                  ثبت نوبت لزوماً به معنی پرداخت موفق نیست. رسید ارسالی یا گفته مشتری را تأیید پرداخت در نظر نگیرید؛ فقط وضعیت تأییدشده در سامانه ملاک است. در صورت ابهام، موضوع را به مدیریت ارجاع دهید.
                </GuideCard>
              </div>
              <div className="mt-3 rounded-2xl border border-rose-300/15 bg-rose-300/[0.05] p-4">
                <div className="flex items-center gap-2 text-sm font-black text-rose-100"><Info size={17} /> لغو نوبت را با دقت انجام دهید</div>
                <p className="mt-2 text-xs leading-7 text-slate-300">در پنل امکان لغو نوبت وجود دارد. چون این کار روی برنامه مشتری اثر می‌گذارد، فقط در صورت ضرورت و طبق هماهنگی سالن از آن استفاده کنید. اگر اشتباهی لغو شد، سریعاً مدیریت را مطلع کنید.</p>
              </div>
            </section>

            <section id="schedule" className="scroll-mt-6">
              <div className="mb-4"><div className="text-[11px] font-bold text-amber-200">۰۳ · زمان‌بندی</div><h2 className="mt-2 text-2xl font-black">تنظیم شیفت کاری و مرخصی</h2></div>
              <div className="grid gap-3 md:grid-cols-2">
                <GuideCard icon={Clock} title="ثبت شیفت جدید">
                  تاریخ موردنظر را از تقویم انتخاب کنید. در قسمت تعریف شیفت، ساعت شروع و پایان را تعیین و گزینه «ذخیره شیفت» را انتخاب کنید. شیفت‌های ثبت‌شده همان تاریخ در فهرست پایین فرم نمایش داده می‌شوند.
                </GuideCard>
                <GuideCard icon={CalendarOff} title="ثبت روز تعطیل یا مرخصی">
                  ابتدا روز موردنظر را انتخاب و سپس گزینه «تعطیل کردن این روز» را بزنید. برای بازگرداندن روز به حالت کاری، همان گزینه را دوباره انتخاب کنید. قبل از تعطیل‌کردن روزی که نوبت دارد، حتماً با مدیریت هماهنگ کنید.
                </GuideCard>
              </div>
              <div className="mt-3 rounded-2xl border border-white/10 bg-white/[0.035] p-4">
                <div className="text-xs font-black text-amber-100">چک‌کردن برنامه هفتگی</div>
                <p className="mt-2 text-xs leading-7 text-slate-400">پنل تقویم چند روز آینده را در اختیار شما می‌گذارد. پیشنهاد می‌شود ابتدای هر روز، نوبت‌ها و شیفت همان روز و سپس روز بعد را بررسی کنید. تغییر ساعت کاری را به لحظه آخر موکول نکنید.</p>
              </div>
            </section>

            <section id="profile" className="scroll-mt-6">
              <div className="mb-4"><div className="text-[11px] font-bold text-amber-200">۰۴ · حساب کاربری</div><h2 className="mt-2 text-2xl font-black">پروفایل و تنظیمات شخصی</h2></div>
              <div className="grid gap-3 md:grid-cols-2">
                <GuideCard icon={Settings2} title="حداقل زمان رزرو از قبل">
                  اگر این گزینه در حساب شما فعال باشد، می‌توانید حداقل فاصله زمانی لازم برای رزرو را تنظیم کنید. مقدار را مطابق توافق با مدیریت انتخاب کنید؛ تغییر آن ممکن است روی زمان‌های قابل رزرو مشتریان اثر بگذارد.
                </GuideCard>
                <GuideCard icon={Palette} title="رنگ و حالت نمایش">
                  در صورت فعال بودن تنظیمات ظاهری، رنگ تأکیدی و حالت روشن یا تاریک را انتخاب و ذخیره کنید. تنظیمات ظاهری مربوط به حساب شماست و قرار نیست ظاهر پنل سایر آرایشگران را تغییر دهد.
                </GuideCard>
                <GuideCard icon={Wallet} title="آمار و درآمد">
                  در بخش آمار شخصی، اطلاعاتی مانند درآمد امروز و تعداد مراجعین نمایش داده می‌شود. این اعداد را از پنل بخوانید و برای گزارش یا تسویه نهایی، ملاک و تأیید مدیریت سالن را در نظر بگیرید.
                </GuideCard>
                <GuideCard icon={ShieldCheck} title="نگهداری از حساب">
                  رمز عبور را در اختیار دیگران قرار ندهید، روی دستگاه عمومی وارد حساب نمانید و اگر احتمال می‌دهید اطلاعات ورودتان افشا شده، سریعاً به مدیریت اطلاع دهید.
                </GuideCard>
              </div>
            </section>

            <section id="bale" className="scroll-mt-6">
              <div className="mb-4"><div className="text-[11px] font-bold text-amber-200">۰۵ · اعلان‌ها</div><h2 className="mt-2 text-2xl font-black">اتصال حساب شخصی به ربات بله</h2></div>
              <div className="rounded-2xl border border-cyan-200/15 bg-gradient-to-br from-cyan-300/[0.08] to-[#111824] p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-xl bg-cyan-200/10 text-cyan-100"><MessageCircle size={22} /></div><div><h3 className="font-black">مراحل اتصال بله</h3><p className="mt-1 text-[10px] text-slate-400">برای دریافت اعلان‌های مرتبط با حساب خودتان</p></div></div>
                  <a href="https://ble.ir" target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-cyan-100/20 px-3 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-100/10">باز کردن بله <ExternalLink size={14} /></a>
                </div>
                <ol className="mt-5 space-y-3">
                  {[
                    ["۱", "لینک رسمی ربات را از مدیریت سالن دریافت کنید؛ از لینک‌های ناشناس استفاده نکنید."],
                    ["۲", "ربات را در پیام‌رسان بله باز کنید و دکمه Start یا شروع را بزنید."],
                    ["۳", "به مدیریت اطلاع دهید تا شناسه عددی چت مربوط به حساب شما را بررسی و اعلام کند."],
                    ["۴", "در پنل آرایشگر، قسمت «چت آیدی بله» را پیدا کنید و شناسه عددی را بدون فاصله وارد کنید."],
                    ["۵", "گزینه «ذخیره تنظیمات من» را بزنید و از مدیریت بخواهید در صورت امکان اتصال را بررسی کند."],
                  ].map(([n, text]) => <li key={n} className="flex gap-3 rounded-xl border border-white/10 bg-black/15 p-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-cyan-200/10 text-xs font-black text-cyan-100">{n}</span><p className="text-xs leading-7 text-slate-300">{text}</p></li>)}
                </ol>
                <div className="mt-4 rounded-xl border border-amber-200/15 bg-amber-200/[0.05] p-3 text-xs leading-7 text-amber-50/80">نکته: صرفاً Start کردن ربات، شناسه را در پروفایل شما ثبت نمی‌کند؛ ثبت شناسه عددی در پنل و ذخیره تنظیمات نیز لازم است.</div>
              </div>
            </section>

            <section id="tools" className="scroll-mt-6">
              <div className="mb-4"><div className="text-[11px] font-bold text-amber-200">۰۶ · ابزارهای تکمیلی</div><h2 className="mt-2 text-2xl font-black">خدمات، نمونه‌کار و کد تخفیف</h2></div>
              <div className="grid gap-3 md:grid-cols-2">
                <GuideCard icon={Scissors} title="مدیریت خدمات اختصاصی">
                  در قسمت خدمات اختصاصی، در صورت داشتن دسترسی می‌توانید عنوان خدمت، مدت آن به دقیقه و قیمت را وارد و ذخیره کنید. فهرست خدمات فعال خود را در همان بخش می‌بینید. پیش از تغییر قیمت یا مدت، هماهنگی لازم را انجام دهید.
                </GuideCard>
                <GuideCard icon={ImageIcon} title="افزودن نمونه‌کار به گالری">
                  عنوانی روشن برای نمونه‌کار بنویسید، تصویر را از گالری گوشی یا رایانه انتخاب کنید و منتظر پایان بهینه‌سازی تصویر بمانید؛ سپس آپلود را بزنید. برای انتشار تصویر مشتری یا شخص دیگر، اجازه لازم را داشته باشید.
                </GuideCard>
                <GuideCard icon={Tag} title="کدهای تخفیف">
                  اگر این بخش برای شما فعال است، کد تخفیف شخصی و نوع آن را طبق سیاست سالن تعریف کنید. تعداد استفاده از کدها در فهرست قابل مشاهده است. کد یا تخفیف خارج از توافق سالن ایجاد نکنید.
                </GuideCard>
                <GuideCard icon={RefreshCw} title="تازه‌سازی اطلاعات">
                  اگر تغییر جدیدی را نمی‌بینید، از دکمه تازه‌سازی همان بخش استفاده کنید یا صفحه را دوباره بارگذاری کنید. اگر اطلاعات همچنان به‌روز نشد، از مدیریت بخواهید وضعیت حساب و اتصال سامانه را بررسی کند.
                </GuideCard>
              </div>
            </section>

            <section id="faq" className="scroll-mt-6">
              <div className="mb-4 flex items-center gap-2"><HelpCircle className="text-amber-200" size={20} /><div><div className="text-[11px] font-bold text-amber-200">پشتیبانی و رفع مشکل</div><h2 className="mt-1 text-2xl font-black">سؤالات متداول</h2></div></div>
              <div className="space-y-2">
                {faqs.map(([q, a], i) => (
                  <div key={q} className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.035]">
                    <button type="button" onClick={() => setOpenFaq(openFaq === i ? null : i)} aria-expanded={openFaq === i} className="flex w-full items-center justify-between gap-3 px-4 py-4 text-right text-xs font-extrabold sm:text-sm">
                      <span>{q}</span><ChevronDown size={17} className={\`shrink-0 text-amber-200 transition \${openFaq === i ? "rotate-180" : ""}\`} />
                    </button>
                    {openFaq === i && <p className="border-t border-white/10 px-4 py-3 text-xs leading-7 text-slate-400">{a}</p>}
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-3xl border border-amber-200/15 bg-gradient-to-l from-amber-300/10 to-white/[0.03] p-5 sm:p-7">
              <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
                <div><div className="text-lg font-black">همه‌چیز آماده است؟ ✂️</div><p className="mt-2 text-xs leading-6 text-slate-400">برای ورود به کارتابل اختصاصی خود از دکمه زیر استفاده کنید. برای دسترسی یا رفع مشکل نیز با مدیریت سالن هماهنگ باشید.</p></div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={copyPanelLink} className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-3 text-xs font-bold hover:bg-white/10"><Copy size={15} />{copied ? "لینک کپی شد" : "کپی لینک پنل"}</button>
                  <Link href="/operator" className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-300 px-5 py-3 text-xs font-black text-[#17130b] hover:bg-amber-200">ورود به پنل <ArrowLeft size={15} /></Link>
                </div>
              </div>
            </section>
          </div>
        </div>

        <footer className="mt-10 border-t border-white/10 pt-5 text-center text-[10px] leading-6 text-slate-500">
          سالن پیرایش الف · راهنمای جامع استفاده آرایشگران · برای دریافت دسترسی یا رفع مشکل با مدیریت سالن تماس بگیرید.
        </footer>
      </div>
    </main>
  );
}
