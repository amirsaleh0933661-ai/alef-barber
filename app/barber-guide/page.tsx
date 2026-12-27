"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ArrowLeft, CalendarDays, CheckCircle2, ChevronDown, Clock3, MessageCircle,
  ShieldCheck, Smartphone, UserRound, Bell, CreditCard, Scissors, HelpCircle,
  ExternalLink, Copy, LockKeyhole, ClipboardList, Sparkles
} from "lucide-react";

const steps = [
  { n: "۰۱", title: "ورود به پنل آرایشگر", desc: "از دکمه ورود به پنل استفاده کنید. نام کاربری و رمز عبور اختصاصی را از مدیریت سالن دریافت کنید؛ حساب مدیر کل برای آرایشگرها نیست.", icon: LockKeyhole },
  { n: "۰۲", title: "بررسی نوبت‌های خودتان", desc: "پس از ورود، بخش «نوبت‌ها» یا کارتابل خود را باز کنید. تاریخ، ساعت، نام مشتری، خدمات و وضعیت هر رزرو را با دقت بررسی کنید.", icon: CalendarDays },
  { n: "۰۳", title: "اتصال پیام‌رسان بله", desc: "ربات رسمی سالن را فقط از لینکی که مدیریت در اختیارتان می‌گذارد باز کنید و Start را بزنید. سپس شناسه عددی چت بله را از مدیریت دریافت کنید.", icon: MessageCircle },
  { n: "۰۴", title: "ثبت شناسه بله در پنل", desc: "در کارتابل خود، قسمت «چت آیدی بله» را پیدا کنید، شناسه عددی را وارد کنید و «ذخیره تنظیمات من» را بزنید. برای دریافت اعلان‌ها، شناسه باید درست و متعلق به حساب خودتان باشد.", icon: Bell },
  { n: "۰۵", title: "پیگیری و هماهنگی", desc: "وضعیت رزرو و پرداخت را از پنل بررسی کنید. اگر مشتری درخواست تغییر زمان یا خدمت داشت، طبق قوانین سالن با مدیریت هماهنگ کنید.", icon: ClipboardList },
];

const faqs = [
  ["رمز ورود را از کجا بگیرم؟", "مدیر سالن برای هر آرایشگر حساب جداگانه می‌سازد و نام کاربری و رمز اولیه را خصوصی تحویل می‌دهد. رمز را با دیگران به اشتراک نگذارید."],
  ["اگر وارد پنل نشدم چه کنم؟", "ابتدا نام کاربری و رمز را بررسی کنید. اگر مشکل ادامه داشت، از مدیریت بخواهید حساب و دسترسی شما را بررسی کند؛ چندین بار رمز اشتباه وارد نکنید."],
  ["چرا پیام بله برایم نمی‌آید؟", "مطمئن شوید ربات رسمی را Start کرده‌اید، شناسه عددی چت را درست در کارتابل ثبت کرده‌اید و ذخیره تنظیمات موفق بوده است. سپس از مدیریت بخواهید ارسال اعلان آزمایشی را بررسی کند."],
  ["آیا هر رزروی پرداخت‌شده است؟", "خیر. رزرو و پرداخت دو وضعیت جدا هستند. فقط وقتی وضعیت پرداخت در سامانه تأیید شده باشد، آن را پرداخت‌شده در نظر بگیرید؛ تصویر رسید یا پیام مشتری به‌تنهایی تأیید پرداخت نیست."],
  ["آیا می‌توانم اطلاعات آرایشگر دیگری را ببینم؟", "خیر. با حساب اختصاصی خود وارد شوید و فقط اطلاعات و امکاناتی را استفاده کنید که برای نقش شما فعال شده است."],
];

export default function BarberGuidePage() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [copied, setCopied] = useState(false);

  async function copySite() {
    try {
      await navigator.clipboard.writeText("https://alef-barber.vercel.app/operator");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  return (
    <main dir="rtl" className="min-h-screen overflow-hidden bg-[#080b12] text-white">
      <div className="pointer-events-none fixed inset-0 opacity-60" aria-hidden="true">
        <div className="absolute -top-40 right-[-8rem] h-96 w-96 rounded-full bg-amber-500/10 blur-[100px]" />
        <div className="absolute top-[38rem] left-[-10rem] h-96 w-96 rounded-full bg-cyan-500/10 blur-[110px]" />
        <div className="absolute inset-0 bg-[radial-gradient(#ffffff0c_1px,transparent_1px)] [background-size:24px_24px]" />
      </div>

      <div className="relative mx-auto max-w-5xl px-4 pb-16 pt-5 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-3" aria-label="صفحه اصلی سالن">
            <div className="grid h-11 w-11 place-items-center rounded-2xl border border-amber-300/25 bg-amber-300/10 text-amber-200">
              <Scissors size={21} />
            </div>
            <div>
              <div className="text-sm font-black tracking-wide">سالن پیرایش الف</div>
              <div className="mt-1 text-[10px] text-slate-400">راهنمای همکاران و آرایشگران</div>
            </div>
          </Link>
          <Link href="/operator" className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2.5 text-xs font-bold text-slate-200 transition hover:border-amber-300/40 hover:text-amber-200">
            ورود به پنل <ArrowLeft size={15} />
          </Link>
        </header>

        <section className="relative mt-8 overflow-hidden rounded-[2rem] border border-amber-200/15 bg-gradient-to-br from-[#242017] via-[#111722] to-[#0d1420] p-6 shadow-2xl shadow-black/30 sm:p-10">
          <div className="absolute -left-10 -top-16 h-64 w-64 rounded-full border border-amber-200/10" />
          <div className="absolute -left-2 -top-8 h-48 w-48 rounded-full border border-amber-200/10" />
          <div className="relative max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-200/20 bg-amber-200/10 px-3 py-1.5 text-[11px] font-bold text-amber-200">
              <Sparkles size={14} /> راهنمای شروع همکاری
            </div>
            <h1 className="mt-5 text-3xl font-black leading-[1.5] sm:text-5xl">همه‌چیز برای شروع کار با پنل آرایشگری</h1>
            <p className="mt-4 max-w-xl text-sm leading-8 text-slate-300 sm:text-base">
              این راهنما قدم‌به‌قدم به شما کمک می‌کند وارد پنل شوید، نوبت‌ها را پیگیری کنید و حساب بله خود را برای دریافت اعلان‌های سالن متصل کنید.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link href="/operator" className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-300 px-5 py-3 text-sm font-black text-[#17130b] shadow-lg shadow-amber-500/15 transition hover:bg-amber-200">
                ورود به پنل آرایشگر <ArrowLeft size={17} />
              </Link>
              <a href="#steps" className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-5 py-3 text-sm font-bold text-white transition hover:bg-white/10">
                مشاهده آموزش <ArrowLeft size={17} />
              </a>
            </div>
          </div>
        </section>

        <section className="mt-7 grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
            <UserRound className="text-amber-200" size={20} />
            <div className="mt-3 text-sm font-extrabold">حساب اختصاصی</div>
            <p className="mt-1 text-xs leading-6 text-slate-400">هر آرایشگر نام کاربری و رمز مخصوص خودش را دارد.</p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
            <CalendarDays className="text-amber-200" size={20} />
            <div className="mt-3 text-sm font-extrabold">مدیریت نوبت‌ها</div>
            <p className="mt-1 text-xs leading-6 text-slate-400">زمان، خدمات و وضعیت رزروها را از کارتابل بررسی کنید.</p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
            <MessageCircle className="text-amber-200" size={20} />
            <div className="mt-3 text-sm font-extrabold">اتصال به بله</div>
            <p className="mt-1 text-xs leading-6 text-slate-400">با ثبت شناسه چت، اعلان‌های مرتبط را دریافت کنید.</p>
          </div>
        </section>

        <section id="steps" className="mt-12 scroll-mt-8">
          <div className="mb-5 flex items-end justify-between gap-3">
            <div>
              <div className="text-[11px] font-bold text-amber-200">راهنمای گام‌به‌گام</div>
              <h2 className="mt-2 text-2xl font-black">از ورود تا اتصال بله</h2>
            </div>
            <span className="hidden rounded-full border border-white/10 px-3 py-1.5 text-[10px] text-slate-400 sm:inline">۵ مرحله ساده</span>
          </div>
          <div className="space-y-3">
            {steps.map((step) => {
              const Icon = step.icon;
              return (
                <article key={step.n} className="flex gap-4 rounded-2xl border border-white/10 bg-[#111824]/90 p-4 sm:gap-5 sm:p-5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-amber-200/15 bg-amber-200/10 text-amber-200">
                    <Icon size={21} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-black text-amber-200">{step.n}</span>
                      <h3 className="text-sm font-black sm:text-base">{step.title}</h3>
                    </div>
                    <p className="mt-2 text-xs leading-7 text-slate-400 sm:text-sm">{step.desc}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className="mt-10 grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-cyan-200/15 bg-cyan-300/[0.06] p-5">
            <div className="flex items-center gap-2 text-cyan-100"><Smartphone size={19} /><h2 className="font-black">اتصال حساب بله</h2></div>
            <p className="mt-3 text-xs leading-7 text-slate-300">۱) لینک ربات رسمی را از مدیریت سالن بگیرید. ۲) ربات را باز کنید و Start را بزنید. ۳) شناسه عددی چت خود را از مدیریت دریافت کنید. ۴) در پنل، آن را در بخش «چت آیدی بله» وارد و ذخیره کنید.</p>
            <div className="mt-4 rounded-xl border border-cyan-100/10 bg-black/20 p-3 text-[11px] leading-6 text-cyan-50/80">اگر شناسه را ندارید، عدد یا اطلاعات حدسی وارد نکنید؛ از مدیریت بخواهید شناسه چت شما را از پیام دریافتی ربات استخراج و برایتان ارسال کند.</div>
            <a href="https://ble.ir" target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 text-xs font-extrabold text-cyan-200 hover:text-white">باز کردن پیام‌رسان بله <ExternalLink size={14} /></a>
          </div>
          <div className="rounded-2xl border border-amber-200/15 bg-amber-300/[0.06] p-5">
            <div className="flex items-center gap-2 text-amber-100"><ShieldCheck size={19} /><h2 className="font-black">نکات مهم امنیتی و پرداخت</h2></div>
            <ul className="mt-3 space-y-2 text-xs leading-7 text-slate-300">
              <li>• رمز عبور و کدهای ورود را فقط نزد خود نگه دارید.</li>
              <li>• با حساب آرایشگر دیگر یا حساب مدیر کل وارد نشوید.</li>
              <li>• رسید ارسالی مشتری به‌تنهایی تأیید پرداخت نیست.</li>
              <li>• فقط وضعیت تأییدشده در پنل را مبنای پرداخت قرار دهید.</li>
              <li>• تغییر ساعت یا خدمات را طبق روال سالن با مدیریت هماهنگ کنید.</li>
            </ul>
          </div>
        </section>

        <section className="mt-12">
          <div className="mb-4 flex items-center gap-2"><HelpCircle className="text-amber-200" size={20} /><h2 className="text-xl font-black">پرسش‌های متداول</h2></div>
          <div className="space-y-2">
            {faqs.map(([q, a], i) => (
              <div key={q} className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.035]">
                <button onClick={() => setOpenFaq(openFaq === i ? null : i)} className="flex w-full items-center justify-between gap-3 px-4 py-4 text-right text-xs font-extrabold sm:text-sm">
                  <span>{q}</span><ChevronDown size={17} className={`shrink-0 text-amber-200 transition ${openFaq === i ? "rotate-180" : ""}`} />
                </button>
                {openFaq === i && <p className="border-t border-white/10 px-4 py-3 text-xs leading-7 text-slate-400">{a}</p>}
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10 rounded-3xl border border-amber-200/15 bg-gradient-to-l from-amber-300/10 to-white/[0.03] p-5 sm:p-7">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
            <div>
              <div className="text-lg font-black">آماده شروع هستید؟ ✂️</div>
              <p className="mt-2 text-xs leading-6 text-slate-400">برای ورود به کارتابل اختصاصی خود از لینک زیر استفاده کنید.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={copySite} className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-3 text-xs font-bold hover:bg-white/10">
                <Copy size={15} /> {copied ? "کپی شد" : "کپی لینک پنل"}
              </button>
              <Link href="/operator" className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-300 px-5 py-3 text-xs font-black text-[#17130b] hover:bg-amber-200">
                ورود به پنل <ArrowLeft size={15} />
              </Link>
            </div>
          </div>
        </section>

        <footer className="mt-10 border-t border-white/10 pt-5 text-center text-[10px] leading-6 text-slate-500">
          سالن پیرایش الف · راهنمای استفاده آرایشگران · برای دریافت دسترسی یا رفع مشکل با مدیریت سالن تماس بگیرید.
        </footer>
      </div>
    </main>
  );
}
