'use client';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { 
  Calendar, Clock, ShieldCheck, User, Sparkles, Tag, Check, 
  AlertCircle, CheckCircle2, Scissors, Timer, Info, Share2, Copy, 
  X, Sun, Moon, Phone, MapPin, CreditCard, Lock, Image as ImageIcon, Ban,
  Download, ArrowLeft, Smartphone, Share, PlusSquare, Search, AlertTriangle, Trash2, RefreshCw,
  Globe, MessageCircle, Navigation, ExternalLink, MapPinned, Zap, ArrowUpRight, ArrowDown, ArrowUpLeft, Play,
} from 'lucide-react';

function InstagramSvg({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5"/>
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/>
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5"/>
    </svg>
  );
}

function formatDuration(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h} ساعت و ${m} دقیقه`;
  if (h > 0) return `${h} ساعت`;
  return `${m} دقیقه`;
}

function getShamsiNext7Days() {
  const days = [];
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now);
    d.setDate(now.getDate() + i);

    const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(d);

    let year = '', month = '', day = '';
    for (const p of parts) {
      if (p.type === 'year') year = p.value;
      if (p.type === 'month') month = p.value;
      if (p.type === 'day') day = p.value;
    }

    const weekdayFa = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { weekday: 'long' }).format(d);
    const monthFa = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'long' }).format(d);
    const fullDate = `${year}/${month}/${day}`;

    days.push({
      date: fullDate,
      dayNum: day,
      weekday: i === 0 ? 'امروز' : i === 1 ? 'فردا' : weekdayFa,
      label: `${weekdayFa} ${day} ${monthFa}`,
      isToday: i === 0
    });
  }
  return days;
}

function timeToMins(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function minsToTime(m: number): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function getFirstName(fullName: string) {
  if (!fullName) return 'مشتری';
  const clean = fullName.trim();
  return clean.split(' ')[0] || clean;
}

function PaymentTimer({ expiresAt, onExpire }: { expiresAt?: string; onExpire: () => void }) {
  const [timeLeft, setTimeLeft] = useState<number>(300);

  useEffect(() => {
    let initialSeconds = 300;
    if (expiresAt) {
      const diff = Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000);
      if (diff > 0) initialSeconds = diff;
    }
    setTimeLeft(initialSeconds);

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          onExpire();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [expiresAt]);

  const mins = Math.floor(timeLeft / 60);
  const secs = timeLeft % 60;
  const progressPercent = (timeLeft / 300) * 100;

  return (
    <div className="space-y-2 bg-slate-950/80 p-4 rounded-2xl border border-slate-800">
      <div className="flex justify-between items-center text-xs font-bold">
        <span className="text-amber-400 flex items-center gap-1.5">
          <Timer className="w-4 h-4 animate-spin" /> مهلت باقی‌مانده واریز:
        </span>
        <span className="font-mono text-white text-sm">
          {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
        </span>
      </div>
      <div className="w-full bg-slate-800 h-2.5 rounded-full overflow-hidden p-0.5">
        <div 
          className="bg-gradient-to-l from-amber-500 to-emerald-400 h-full rounded-full transition-all duration-1000 shadow-[0_0_12px_rgba(245,158,11,0.5)]"
          style={{ width: `${progressPercent}%` }}
        />
      </div>
    </div>
  );
}

export default function BookingPage() {
  const [hasEntered, setHasEntered] = useState(true);
  const [showWelcome, setShowWelcome] = useState(true);
  const [shamsiDays, setShamsiDays] = useState<any[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [currentTotalMins, setCurrentTotalMins] = useState<number>(0);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isDataLoaded, setIsDataLoaded] = useState<boolean>(false);
  const [dataLoadError, setDataLoadError] = useState<boolean>(false);
  const [currentYear, setCurrentYear] = useState<number>(2026);

  const [db, setDb] = useState<any>({ 
    operators: [], 
    services: [], 
    portfolios: [],
    intervals: [], 
    bookings: [], 
    discounts: [], 
    off_days: [],
    salon_info: { name: 'سالن پیرایش الف' },
    current_theme: 'dark' 
  });

  const [operatorId, setOperatorId] = useState<number>(1);
  const [hasSelectedBarber, setHasSelectedBarber] = useState(false);
  const [bookingMode, setBookingMode] = useState<'specific' | 'first_available'>('specific');
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [selectedStartTime, setSelectedStartTime] = useState<string | null>(null);

  const [discountInput, setDiscountInput] = useState('');
  const [appliedDiscount, setAppliedDiscount] = useState<{ code: string; type: 'percent' | 'fixed'; value: number } | null>(null);
  const [discountMsg, setDiscountMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [connectBale, setConnectBale] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const [customInvoice, setCustomInvoice] = useState<any | null>(null);

  useEffect(() => {
    if (!customInvoice) return;
    const previousOverflow = document.body.style.overflow;
    const previousTouchAction = document.body.style.touchAction;
    document.body.style.overflow = 'hidden';
    document.body.style.touchAction = 'none';
    document.body.dataset.alefPaymentScrollLock = 'true';
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.touchAction = previousTouchAction;
      delete document.body.dataset.alefPaymentScrollLock;
    };
  }, [customInvoice]);
  const [receipt, setReceipt] = useState<any | null>(null);
  const [baleLinkLoading, setBaleLinkLoading] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [isSavingReceipt, setIsSavingReceipt] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelRefInput, setCancelRefInput] = useState('');
  const [cancelPhoneInput, setCancelPhoneInput] = useState('');
  const [isCanceling, setIsCanceling] = useState(false);
  const [cancelSuccessData, setCancelSuccessData] = useState<any>(null);

  const [customerThemeOverrides, setCustomerThemeOverrides] = useState<Record<string, { accent: 'silver' | 'gold' | 'copper' | 'emerald' | 'ivory'; mode: 'dark' | 'light' }>>({});
  const [customerStudioTheme, setCustomerStudioTheme] = useState<{ accent: 'silver' | 'gold' | 'copper' | 'emerald' | 'ivory'; mode: 'dark' | 'light' } | null>(null);
  const [customerThemeReady, setCustomerThemeReady] = useState(false);
  const [showThemePanel, setShowThemePanel] = useState(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<any>(null);
  const [isStandalone, setIsStandalone] = useState(false);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
  };

  const loadData = async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/booking');
      const data = await res.json();
      setDb(data);
      setDataLoadError(false);

      const barbers = (data.operators || []).filter((o: any) => o.role !== 'developer');
      if (barbers.length > 0 && !barbers.some((b: any) => b.id === operatorId)) {
        setOperatorId(barbers[0].id);
      }

      const opServices = (data.services || []).filter((s: any) => s.operator_id === operatorId);
      if (opServices.length > 0 && selectedServices.length === 0) {
        setSelectedServices([opServices[0].id]);
      }
    } catch {
      console.error('خطا در بارگذاری اطلاعات');
      setDataLoadError(true);
    } finally {
      setIsDataLoaded(true);
      setTimeout(() => setIsRefreshing(false), 400);
    }
  };

  useEffect(() => {
    try {
      const studioSaved = localStorage.getItem('alef_customer_studio_theme');
      if (studioSaved) {
        const value = JSON.parse(studioSaved);
        if (value && ['silver','gold','copper','emerald','ivory'].includes(value.accent) && ['dark','light'].includes(value.mode)) {
          setCustomerStudioTheme({ accent: value.accent, mode: value.mode });
        }
      }
      const saved = localStorage.getItem('alef_customer_themes_by_barber');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const valid: Record<string, { accent: 'silver' | 'gold' | 'copper' | 'emerald' | 'ivory'; mode: 'dark' | 'light' }> = {};
          for (const [barberId, value] of Object.entries(parsed as Record<string, any>)) {
            if (value && ['silver','gold','copper','emerald','ivory'].includes(value.accent) && ['dark','light'].includes(value.mode)) {
              valid[barberId] = { accent: value.accent, mode: value.mode };
            }
          }
          setCustomerThemeOverrides(valid);
        }
      }
      localStorage.removeItem('alef_customer_accent');
      localStorage.removeItem('alef_customer_mode');
    } catch {} finally { setCustomerThemeReady(true); }
  }, []);

  useEffect(() => {
    if (!customerThemeReady) return;
    try {
      localStorage.setItem('alef_customer_themes_by_barber', JSON.stringify(customerThemeOverrides));
      if (customerStudioTheme) localStorage.setItem('alef_customer_studio_theme', JSON.stringify(customerStudioTheme));
      else localStorage.removeItem('alef_customer_studio_theme');
    } catch {}
  }, [customerThemeOverrides, customerStudioTheme, customerThemeReady]);

  useEffect(() => {
    setCurrentYear(new Date().getFullYear());
    const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
    setIsStandalone(standalone);
    const onBeforeInstall = (event: any) => {
      event.preventDefault();
      setDeferredInstallPrompt(event);
    };
    const onInstalled = () => {
      setIsStandalone(true);
      setDeferredInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);

    const days = getShamsiNext7Days();
    setShamsiDays(days);
    if (days.length > 0) setSelectedDate(days[0].date);
    const n = new Date();
    setCurrentTotalMins(n.getHours() * 60 + n.getMinutes());
    loadData();

    // بازیابی فاکتور در صورت برگشت مشتری از درگاه یا بارگذاری دوباره صفحه
    try {
      const savedPayment = sessionStorage.getItem('alef_pending_payment');
      if (savedPayment) {
        const pending = JSON.parse(savedPayment);
        const returnedBookingId = new URLSearchParams(window.location.search).get('booking_id');
        const matchesReturn = !returnedBookingId || String(pending.booking_id) === String(returnedBookingId);
        const notExpired = !pending.expires_at || new Date(pending.expires_at).getTime() > Date.now();
        if (pending?.booking_id && pending?.access_token && matchesReturn && notExpired) {
          setCustomInvoice(pending);
        } else if (!notExpired || (returnedBookingId && !matchesReturn)) {
          sessionStorage.removeItem('alef_pending_payment');
        }
      }
    } catch (error) {
      console.error('Could not restore pending payment:', error);
      sessionStorage.removeItem('alef_pending_payment');
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const checkCurrentPayment = async (manual = false, invoiceOverride: any = customInvoice) => {
    const invoice = invoiceOverride;
    if (!invoice?.booking_id && !invoice?.tracking_code) return false;
    try {
      const res = await fetch('/api/booking', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
        body: JSON.stringify({
          action: 'check_booking_status',
          booking_id: invoice.booking_id || invoice.tracking_code,
          access_token: invoice.access_token
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'payment_status_request_failed');
      if (data.review_required) {
        showToast(data.message || 'پرداخت شما دریافت شده اما نیاز به بررسی فوری سالن دارد. لطفاً با پشتیبانی تماس بگیرید.', 'error');
        return false;
      }
      if (data.found && data.paid && data.booking) {
        setReceipt(data.booking);
        setCustomInvoice(null);
        try { sessionStorage.removeItem('alef_pending_payment'); } catch {}
        showToast('پرداخت با موفقیت تأیید شد و نوبت قطعی است ✓', 'success');
        void loadData();
        return true;
      }
      if (manual) showToast('درگاه هنوز پرداخت را تأیید نکرده است؛ استعلام خودکار ادامه دارد.', 'error');
      return false;
    } catch (error) {
      console.error('Automatic payment status check failed:', error);
      if (manual) showToast('استعلام از درگاه ناموفق بود؛ اتصال سرور یا پاسخ درگاه را بررسی کنید.', 'error');
      return false;
    }
  };

  useEffect(() => {
    const invoice = customInvoice;
    if (!invoice?.booking_id && !invoice?.tracking_code) return;
    let stopped = false;
    let checking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped || checking) return;
      checking = true;
      try {
        await checkCurrentPayment(false, invoice);
      } finally {
        checking = false;
        if (!stopped) timer = setTimeout(poll, 3000);
      }
    };
    // اولین استعلام فوری است؛ سپس هر سه ثانیه و هنگام بازگشت کاربر به صفحه.
    void poll();
    const refreshOnReturn = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('focus', refreshOnReturn);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      window.removeEventListener('focus', refreshOnReturn);
    };
  }, [customInvoice]);

  useEffect(() => {
    const opServices = (db.services || []).filter((s: any) => Number(s.operator_id) === Number(operatorId));
    if (bookingMode === 'first_available' && selectedServices.length > 0) {
      const previousTitles = (db.services || [])
        .filter((s: any) => selectedServices.includes(s.id))
        .map((s: any) => String(s.title || '').trim().toLocaleLowerCase());
      const mappedServices = previousTitles.map((title: string) => opServices.find((s: any) => String(s.title || '').trim().toLocaleLowerCase() === title));
      if (mappedServices.length && mappedServices.every(Boolean)) {
        setSelectedServices(mappedServices.map((s: any) => s.id));
      } else {
        setSelectedServices(opServices.length ? [opServices[0].id] : []);
      }
    } else {
      setSelectedServices(opServices.length ? [opServices[0].id] : []);
      setSelectedStartTime(null);
    }
  }, [operatorId, db.services, bookingMode]);

  const setCurrentCustomerTheme = (patch: Partial<{ accent: 'silver' | 'gold' | 'copper' | 'emerald' | 'ivory'; mode: 'dark' | 'light' }>) => {
    if (!hasSelectedBarber) {
      setCustomerStudioTheme((previous) => ({
        accent: previous?.accent || 'gold',
        mode: previous?.mode || 'dark',
        ...patch
      }));
      return;
    }
    const barberKey = String(operatorId);
    setCustomerThemeOverrides((previous) => ({
      ...previous,
      [barberKey]: {
        accent: previous[barberKey]?.accent || currentOp.theme_accent || 'gold',
        mode: previous[barberKey]?.mode || currentOp.theme_mode || db.current_theme || 'dark',
        ...patch
      }
    }));
  };

  const resetCurrentCustomerTheme = () => {
    if (!hasSelectedBarber) {
      setCustomerStudioTheme(null);
      return;
    }
    const barberKey = String(operatorId);
    setCustomerThemeOverrides((previous) => {
      const next = { ...previous };
      delete next[barberKey];
      return next;
    });
  };

  const toggleClientTheme = () => {
    setCurrentCustomerTheme({ mode: effectiveMode === 'dark' ? 'light' : 'dark' });
  };

  const installApp = async () => {
    if (deferredInstallPrompt) {
      const promptEvent = deferredInstallPrompt;
      promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice?.outcome === 'accepted') setIsStandalone(true);
      setDeferredInstallPrompt(null);
      return;
    }
    showToast('برای نصب در آیفون: Share مرورگر را بزنید و گزینه Add to Home Screen را انتخاب کنید. در اندروید هم از منوی مرورگر «نصب برنامه» را بزنید.', 'success');
  };

  const salon = db.salon_info || {};
  const normalizeInstagram = (value: string) => value.replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '');
  const normalizeUrl = (value: string) => /^https?:\/\//i.test(value) ? value : `https://${value}`;

  const availableBarbers = (db.operators || []).filter((o: any) => o.role !== 'developer');
  const currentOp = availableBarbers.find((o: any) => Number(o.id) === Number(operatorId)) || availableBarbers[0] || { name: 'فرزاد' };
  // The public studio landing page keeps its own identity until a customer chooses a barber.
  // Barber branding is activated only for the selected barber's booking flow.
  const activeCustomerTheme = hasSelectedBarber ? customerThemeOverrides[String(operatorId)] : undefined;
  const effectiveAccent = hasSelectedBarber
    ? (activeCustomerTheme?.accent || currentOp.theme_accent || 'gold')
    : (customerStudioTheme?.accent || 'gold');
  const effectiveMode = hasSelectedBarber
    ? (activeCustomerTheme?.mode || currentOp.theme_mode || db.current_theme || 'dark')
    : (customerStudioTheme?.mode || 'dark');
  const isDark = effectiveMode === 'dark';
  const c = {
    bg: isDark ? 'bg-[#08090d]' : 'bg-[#f4f5f8]',
    text: isDark ? 'text-slate-100' : 'text-[#202536]',
    card: isDark ? 'bg-[#11131b] border-white/10' : 'bg-white border-[#e6e8ef] shadow-[0_18px_55px_rgba(27,35,56,.08)]',
    innerCard: isDark ? 'bg-white/[0.045] border-white/[0.09]' : 'bg-[#f7f8fb] border-[#e7e9f0]',
    input: isDark ? 'bg-[#090b12] border-white/10 text-white' : 'bg-white border-[#d9deea] text-[#202536]',
    muted: isDark ? 'text-slate-400' : 'text-slate-500',
    buttonSelected: 'bg-blue-600 border-blue-500 text-white shadow-lg ring-2 ring-blue-400/40'
  };
  
  const salonPhone = currentOp?.phone || salon.phone || '';
  const salonInstagram = currentOp?.instagram || salon.instagram || '';
  const salonWhatsapp = salon.whatsapp || salon.whatsapp_number || salonPhone;
  const salonWebsite = salon.website || salon.website_url || '';
  const salonTelegram = salon.telegram || salon.telegram_url || '';
  const salonAddress = salon.address || '';
  const salonMapUrl = salon.map_url || salon.google_maps_url || '';

  const currentOpServices = (db.services || []).filter((s: any) => Number(s.operator_id) === Number(operatorId));
  const selectedServiceTitles = currentOpServices
    .filter((s: any) => selectedServices.includes(s.id))
    .map((s: any) => String(s.title || '').trim())
    .filter(Boolean);

  // پیشنهاد صندلی خالی بین تمام آرایشگرها؛ محاسبه بر اساس شیفت، تعطیلی،
  // مدت واقعی خدمات، حداقل زمان رزرو و نوبت‌های فعال هر آرایشگر انجام می‌شود.
  const firstAvailableOptions = (() => {
    if (!selectedServiceTitles.length || !selectedDate) return [];
    const options: any[] = [];
    const today = shamsiDays[0]?.date;
    const datesToCheck = shamsiDays.map((day: any) => day.date);
    for (const barber of availableBarbers) {
      const barberServices = (db.services || []).filter((s: any) => Number(s.operator_id) === Number(barber.id));
      const matchedServices = selectedServiceTitles.map((title: string) =>
        barberServices.find((s: any) => String(s.title || '').trim().toLocaleLowerCase() === title.toLocaleLowerCase())
      );
      if (!matchedServices.length || matchedServices.some((s: any) => !s)) continue;
      const duration = matchedServices.reduce((sum: number, s: any) => sum + Number(s.duration || 30), 0);
      const price = matchedServices.reduce((sum: number, s: any) => sum + Number(s.price || 0), 0);
      for (const candidateDate of datesToCheck) {
      const isOff = (db.off_days || []).some((d: any) => Number(d.operator_id) === Number(barber.id) && d.date === candidateDate);
      if (isOff) continue;
      const intervals = (db.intervals || []).filter((it: any) => Number(it.operator_id) === Number(barber.id) && it.date === candidateDate);
      const bookings = (db.bookings || []).filter((b: any) => {
        if (Number(b.operator_id) !== Number(barber.id) || b.date !== candidateDate || b.is_test) return false;
        if (['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())) return false;
        const created = new Date(b.created_at || 0).getTime();
        const expiredPending = String(b.payment_status || '').toUpperCase() !== 'PAID' && created > 0 && Date.now() - created > 5 * 60 * 1000;
        return !expiredPending;
      });
      const minAdvance = Number(barber.min_advance_hours || 0) * 60;
      for (const interval of intervals) {
        const shiftStart = timeToMins(interval.start_time);
        const shiftEnd = timeToMins(interval.end_time);
        for (let start = shiftStart; start + duration <= shiftEnd; start += 30) {
          if (candidateDate === today && currentTotalMins > 0 && start <= currentTotalMins + minAdvance) continue;
          const end = start + duration;
          const conflict = bookings.some((b: any) => {
            const bStart = timeToMins(b.start_time);
            const bEnd = timeToMins(b.end_time);
            return start < bEnd && bStart < end;
          });
          if (conflict) continue;
          options.push({
            operator: barber,
            date: candidateDate,
            services: matchedServices,
            duration,
            price,
            time: minsToTime(start),
            endTime: minsToTime(end)
          });
        }
      }
      }
    }
    return options.sort((a: any, b: any) =>
      a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.price - b.price || String(a.operator.name).localeCompare(String(b.operator.name), 'fa')
    );
  })();
  const activeServiceObjects = currentOpServices.filter((s: any) => selectedServices.includes(s.id));
  const totalDuration = activeServiceObjects.reduce((sum: number, s: any) => sum + Number(s.duration || 30), 0);
  const subtotalPrice = activeServiceObjects.reduce((sum: number, s: any) => sum + Number(s.price || 0), 0);

  let discountAmount = 0;
  if (appliedDiscount) {
    if (appliedDiscount.type === 'fixed') {
      discountAmount = Math.min(subtotalPrice, appliedDiscount.value);
    } else {
      discountAmount = Math.round((subtotalPrice * appliedDiscount.value) / 100);
    }
  }
  const finalPrice = Math.max(0, subtotalPrice - discountAmount);
  const estimatedEndTime = selectedStartTime ? minsToTime(timeToMins(selectedStartTime) + totalDuration) : '';

  const isSelectedDateOff = (db.off_days || []).some((o: any) => o.operator_id === operatorId && o.date === selectedDate);
  const opIntervalsForDay = (db.intervals || []).filter((it: any) => it.operator_id === operatorId && it.date === selectedDate);
  const dayBookings = (db.bookings || []).filter((b: any) => b.operator_id === operatorId && b.date === selectedDate);
  const isSelectedDateToday = shamsiDays.length > 0 && selectedDate === shamsiDays[0]?.date;

  const barberMinAdvanceHours = Number(currentOp?.min_advance_hours) || 0;
  const barberMinAdvanceMins = barberMinAdvanceHours * 60;

  const availableStartSlots: { time: string; available: boolean; tooClose?: boolean; tooLate?: boolean }[] = [];
  if (!isSelectedDateOff) {
    opIntervalsForDay.forEach((interval: any) => {
      const startM = timeToMins(interval.start_time);
      const endM = timeToMins(interval.end_time);
      for (let t = startM; t < endM; t += 30) {
        const candidateStart = t;
        const timeStr = minsToTime(candidateStart);

        let isTooClose = false;
        if (isSelectedDateToday && currentTotalMins > 0) {
          if (candidateStart <= currentTotalMins + barberMinAdvanceMins) {
            isTooClose = true;
          }
        }

        if (availableStartSlots.some(s => s.time === timeStr)) continue;

        const doesNotFitShift = candidateStart + totalDuration > endM;
        let hasConflict = false;
        for (const b of dayBookings) {
          const bStart = timeToMins(b.start_time);
          const bEnd = timeToMins(b.end_time);
          if (candidateStart < bEnd && bStart < (candidateStart + totalDuration)) {
            hasConflict = true;
            break;
          }
        }

        availableStartSlots.push({
          time: timeStr,
          available: !hasConflict && !isTooClose && !doesNotFitShift,
          tooClose: isTooClose,
          tooLate: doesNotFitShift
        });
      }
    });
    availableStartSlots.sort((a, b) => a.time.localeCompare(b.time));
  }

  const toggleService = (srvId: string) => {
    if (selectedServices.includes(srvId)) {
      if (selectedServices.length === 1) return;
      setSelectedServices(selectedServices.filter(id => id !== srvId));
      setSelectedStartTime('');
    } else {
      setSelectedServices([...selectedServices, srvId]);
      setSelectedStartTime('');
    }
    setSelectedStartTime(null);
  };

  const handleApplyDiscount = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = discountInput.trim().toUpperCase();
    if (!clean) return;
    const found = (db.discounts || []).find((d: any) => d.code === clean && d.active);
    if (found) {
      if (found.operator_id && Number(found.operator_id) !== Number(operatorId)) {
        setAppliedDiscount(null);
        setDiscountMsg({ type: 'err', text: 'این کد تخفیف مخصوص این آرایشگر نیست.' });
        showToast('این کد تخفیف مخصوص این آرایشگر نیست.', 'error');
        return;
      }
      const dType = found.type || 'percent';
      const dVal = Number(found.value ?? found.percent);
      setAppliedDiscount({ code: found.code, type: dType, value: dVal });
      setDiscountMsg({ type: 'ok', text: 'کد تخفیف اعمال شد.' });
      showToast('کد تخفیف با موفقیت اعمال شد.', 'success');
    } else {
      setAppliedDiscount(null);
      setDiscountMsg({ type: 'err', text: 'کد تخفیف معتبر نیست.' });
      showToast('کد تخفیف معتبر نیست.', 'error');
    }
  };

  const handleProceedPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim() || !selectedStartTime || selectedServices.length === 0) {
      showToast('لطفاً تمامی اطلاعات را کامل وارد کنید.', 'error');
      return;
    }

    setIsSubmitting(true);
    const chosenServiceTitles = activeServiceObjects.map((s: any) => s.title);
    const bookingId = 'bk_' + Date.now();

    try {
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'request_card_payment',
          operator_id: operatorId,
          date: selectedDate,
          start_time: selectedStartTime,
          total_duration: totalDuration,
          customer_name: name.trim(),
          customer_phone: phone.trim(),
          services: chosenServiceTitles,
          discount_code: appliedDiscount?.code || null,
          amount: finalPrice,
          booking_id: bookingId
        })
      });

      const result = await res.json();
      setIsSubmitting(false);

      if (result.success && result.card_number) {
        const pendingInvoice = { ...result, booking_id: bookingId };
        setCustomInvoice(pendingInvoice);
        try { sessionStorage.setItem('alef_pending_payment', JSON.stringify(pendingInvoice)); } catch (error) {
          console.error('Could not save pending payment:', error);
        }
        showToast('فاکتور پرداخت صادر شد؛ پس از تأیید درگاه، رسید به‌صورت خودکار نمایش داده می‌شود.', 'success');
      } else {
        showToast(result.error || 'خطا در صدور فاکتور', 'error');
      }
    } catch {
      setIsSubmitting(false);
      showToast('خطای ارتباط با سرور', 'error');
    }
  };

  const handleCustomerCancelBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = cancelRefInput.trim().toUpperCase();
    if (!cleanCode) return;
    setIsCanceling(true);
    try {
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel_booking_by_customer', code: cleanCode, customer_phone: cancelPhoneInput.trim() })
      });
      const result = await res.json();
      setIsCanceling(false);
      if (result.success) {
        setCancelSuccessData(result);
        loadData();
      } else {
        showToast(result.error || 'نوبتی یافت نشد.', 'error');
      }
    } catch {
      setIsCanceling(false);
      showToast('خطا در ارتباط با سرور', 'error');
    }
  };

  const copyAppointmentText = () => {
    if (!receipt) return;
    const servicesText = (receipt.services || []).join('، ') || 'خدمات سالن';
    const timeRange = receipt.end_time ? `${receipt.start_time} الی ${receipt.end_time}` : receipt.start_time;
    const text = `رسید نوبت ${salon.name || 'سالن پیرایش الف'}\n${getFirstName(receipt.customer_name)} عزیز، نوبت شما قطعی شد:\nآرایشگر: ${receipt.operator_name}\nخدمات: ${servicesText}\nتاریخ: ${receipt.date}\nساعت: ${timeRange}\nمبلغ پرداختی: ${Number(receipt.amount || 0).toLocaleString('fa-IR')} تومان\nکد پیگیری: ${receipt.ref_id || receipt.id}\n\nلطفاً هنگام مراجعه به سالن این رسید را نشان دهید.`;
    navigator.clipboard.writeText(text);
    setCopiedNote(true);
    setTimeout(() => setCopiedNote(false), 2500);
  };

  const connectReceiptToBale = async () => {
    if (!receipt?.id || !receipt?.bale_link_access_token) {
      showToast('برای این رسید امکان ساخت لینک اتصال وجود ندارد؛ لطفاً وضعیت پرداخت را دوباره بررسی کن.', 'error');
      return;
    }
    const baleWindow = window.open('about:blank', '_blank');
    setBaleLinkLoading(true);
    try {
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create_bale_link', booking_id: receipt.id, access_token: receipt.bale_link_access_token })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.url) throw new Error(data.error || 'ساخت لینک اتصال ناموفق بود.');
      if (baleWindow) { baleWindow.opener = null; baleWindow.location.href = data.url; }
      else window.location.href = data.url;
      showToast('ربات بله باز شد؛ Start را بزن تا یادآوری نوبتت فعال شود.', 'success');
    } catch (error: any) {
      if (baleWindow && !baleWindow.closed) baleWindow.close();
      showToast(error?.message || 'اتصال به ربات بله انجام نشد.', 'error');
    } finally {
      setBaleLinkLoading(false);
    }
  };

  const downloadReceiptScreenshot = () => {
    if (!receipt) return;
    setIsSavingReceipt(true);
    try {
      const canvas = document.createElement('canvas');
      const W = 900;
      const H = 1220;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const drawRoundRect = (x: number, y: number, w: number, h: number, r: number) => {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
      };

      // پس‌زمینه
      ctx.fillStyle = '#07090f';
      ctx.fillRect(0, 0, W, H);

      // کارت اصلی رسید
      drawRoundRect(40, 40, W - 80, H - 80, 40);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.stroke();

      // دایره تیک سبز
      ctx.beginPath();
      ctx.arc(W / 2, 130, 46, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#10b981';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(W / 2 - 20, 130);
      ctx.lineTo(W / 2 - 5, 146);
      ctx.lineTo(W / 2 + 22, 114);
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#34d399';
      ctx.stroke();

      // عنوان و نام سالن
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px Tahoma, Arial, sans-serif';
      ctx.fillText('پرداخت تایید شد و نوبت قطعی گردید', W / 2, 225);

      ctx.fillStyle = '#34d399';
      ctx.font = 'bold 24px Tahoma, Arial, sans-serif';
      ctx.fillText(salon.name || 'سالن پیرایش الف', W / 2, 268);

      // کادر پیغام ارائه رسید به سالن
      drawRoundRect(80, 298, W - 160, 86, 22);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.stroke();

      ctx.fillStyle = '#fcd34d';
      ctx.font = 'bold 22px Tahoma, Arial, sans-serif';
      ctx.fillText('لطفاً هنگام مراجعه به سالن، این رسید را نشان دهید', W / 2, 349);

      // کادر جدول اطلاعات
      drawRoundRect(80, 412, W - 160, 560, 26);
      ctx.fillStyle = '#090e1a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1e293b';
      ctx.stroke();

      const servicesText = (receipt.services || []).join('، ') || 'خدمات سالن';
      const timeRange = receipt.end_time ? `${receipt.start_time} الی ${receipt.end_time}` : receipt.start_time;
      const rows = [
        { label: 'نام مشتری:', value: receipt.customer_name || 'نامشخص', color: '#ffffff' },
        { label: 'شماره تماس:', value: receipt.customer_phone || '-', color: '#e2e8f0' },
        { label: 'آرایشگر:', value: receipt.operator_name || '-', color: '#60a5fa' },
        { label: 'خدمات:', value: servicesText.length > 34 ? servicesText.slice(0, 34) + '...' : servicesText, color: '#f8fafc' },
        { label: 'تاریخ نوبت:', value: receipt.date || '-', color: '#ffffff' },
        { label: 'ساعت رزرو:', value: timeRange || '-', color: '#34d399' },
        { label: 'مبلغ پرداختی:', value: `${Number(receipt.amount || 0).toLocaleString('fa-IR')} تومان`, color: '#34d399' },
        { label: 'کد پیگیری:', value: String(receipt.ref_id || receipt.id || '-'), color: '#fbbf24' }
      ];

      let y = 468;
      rows.forEach((row, idx) => {
        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '22px Tahoma, Arial, sans-serif';
        ctx.fillText(row.label, W - 115, y);

        ctx.textAlign = 'left';
        ctx.fillStyle = row.color;
        ctx.font = 'bold 23px Tahoma, Arial, sans-serif';
        ctx.fillText(row.value, 115, y);

        if (idx < rows.length - 1) {
          ctx.beginPath();
          ctx.moveTo(110, y + 24);
          ctx.lineTo(W - 110, y + 24);
          ctx.lineWidth = 1;
          ctx.strokeStyle = '#1e293b';
          ctx.stroke();
        }
        y += 66;
      });

      // کادر نکات مهم
      drawRoundRect(80, 996, W - 160, 136, 22);
      ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.35)';
      ctx.stroke();

      ctx.direction = 'rtl';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#93c5fd';
      ctx.font = 'bold 21px Tahoma, Arial, sans-serif';
      ctx.fillText('نکات مهم حضور در سالن:', W - 110, 1038);

      ctx.fillStyle = '#dbeafe';
      ctx.font = '19px Tahoma, Arial, sans-serif';
      const arrival = salon.arrival_rule || 'لطفاً ۵ الی ۱۰ دقیقه قبل از ساعت رزرو در سالن حضور داشته باشید.';
      ctx.fillText(`• ${arrival.length > 62 ? arrival.slice(0, 62) + '...' : arrival}`, W - 110, 1076);
      const addrLine = salonAddress ? `نشانی: ${salonAddress}` : 'کد پیگیری را برای پیگیری یا لغو نوبت نزد خود نگه دارید.';
      ctx.fillText(`• ${addrLine.length > 62 ? addrLine.slice(0, 62) + '...' : addrLine}`, W - 110, 1110);

      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `receipt-${receipt.ref_id || receipt.id || 'alef'}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast('تصویر رسید با موفقیت ذخیره شد ✓', 'success');
    } catch {
      showToast('خطا در ذخیره تصویر رسید', 'error');
    } finally {
      setIsSavingReceipt(false);
    }
  };

  const currentOpPortfolios = (db.portfolios || []).filter((p: any) => p.operator_id === operatorId);

  return (
    <main onInvalidCapture={(event) => {
      event.preventDefault();
      const field = event.target as HTMLInputElement;
      const message = field.validity.valueMissing
        ? (field.type === 'tel' ? 'لطفاً شماره تماس را وارد کنید.' : 'لطفاً این قسمت را تکمیل کنید.')
        : field.validity.typeMismatch
          ? 'لطفاً مقدار واردشده را بررسی کنید.'
          : 'اطلاعات واردشده معتبر نیست؛ لطفاً اصلاحش کنید.';
      field.blur();
      showToast(message, 'error');
    }} data-accent={effectiveAccent} className={`booking-page ${isDark ? 'theme-dark' : 'theme-light'} min-h-screen ${c.text} py-5 sm:py-9 px-3 sm:px-6 font-sans relative flex flex-col items-center justify-start overflow-hidden ${isDark ? 'bg-[#07070a]' : 'bg-[#f2f4f8]'}`} dir="rtl">

      <style jsx global>{`
        .booking-page { isolation:isolate; }
        .booking-page .booking-shell { position:relative; overflow:hidden; border-color:rgba(245,190,70,.18); box-shadow:0 24px 90px rgba(0,0,0,.24), inset 0 1px 0 rgba(255,255,255,.06); }
        .booking-page .alef-hero { position:relative; padding:1.15rem 1rem 1.4rem; border-radius:1.5rem; background:radial-gradient(ellipse at 50% 0%,rgba(214,173,104,.13),transparent 72%),linear-gradient(135deg,rgba(255,255,255,.025),transparent 65%); }
        .booking-page .alef-hero h1 { letter-spacing:-.045em; text-wrap:balance; }
        @property --alef-edge-angle{syntax:"<angle>";inherits:false;initial-value:0deg}
        .booking-page .alef-barber-visual{min-height:310px;position:relative;isolation:isolate;overflow:hidden;border:1px solid rgba(203,213,225,.18);border-radius:1.6rem;background:radial-gradient(ellipse at 34% 50%,rgba(66,111,157,.2),transparent 36%),linear-gradient(145deg,#1b2735 0%,#0d131d 58%,#080b11 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 25px 70px rgba(0,0,0,.32)}
        .booking-page .alef-barber-visual:before{content:"";position:absolute;z-index:8;inset:0;padding:1.5px;border-radius:inherit;background:conic-gradient(from var(--alef-edge-angle),rgba(220,38,54,.08),rgba(226,232,240,.72),rgba(36,104,189,.72),rgba(248,250,252,.2),rgba(220,38,54,.72),rgba(220,38,54,.08));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;pointer-events:none;animation:alef-edge-turn 12s linear infinite}
        .booking-page .alef-pole-backlight{position:absolute;width:290px;height:290px;left:30%;top:49%;transform:translate(-50%,-50%);border-radius:50%;background:radial-gradient(circle,rgba(91,145,194,.25),rgba(31,53,78,.12) 42%,transparent 72%);filter:blur(9px)}
        .booking-page .alef-pole-scene{position:absolute;left:30%;top:50%;width:118px;height:276px;transform:translate(-50%,-50%) perspective(900px) rotateY(-17deg) rotateZ(-2deg);filter:drop-shadow(21px 25px 17px rgba(0,0,0,.58))}
        .booking-page .alef-pole-cylinder{position:absolute;inset:16px 13px;border-radius:48px;overflow:hidden;background:linear-gradient(90deg,#536071 0%,#f8fafc 12%,#e7edf4 24%,#fff 42%,#9aa8b8 76%,#354253 100%);box-shadow:inset 8px 0 11px rgba(255,255,255,.8),inset -12px 0 17px rgba(2,8,18,.66),0 0 0 2px rgba(211,222,235,.48),0 0 0 5px rgba(24,35,49,.92),0 0 0 6px rgba(219,229,240,.35)}
        .booking-page .alef-pole-stripes{position:absolute;inset:-85px -48px;background:repeating-linear-gradient(135deg,#f8fafc 0 18px,#d91f35 18px 37px,#f8fafc 37px 55px,#1f65b8 55px 74px,#f8fafc 74px 92px);background-size:100% 196px;animation:alef-pole-spin 2.2s linear infinite;filter:saturate(1.22);transform:translateZ(0)}
        .booking-page .alef-pole-cylinder:before{content:"";position:absolute;z-index:2;inset:0;background:linear-gradient(90deg,rgba(255,255,255,.82) 0%,rgba(255,255,255,.2) 12%,transparent 28%,rgba(255,255,255,.22) 46%,rgba(0,0,0,.12) 68%,rgba(0,0,0,.58) 100%),radial-gradient(ellipse at 48% 50%,transparent 35%,rgba(0,0,0,.24) 100%);pointer-events:none}
        .booking-page .alef-pole-cylinder:after{content:"";position:absolute;z-index:3;inset:0 0 0 12%;width:13%;background:linear-gradient(90deg,rgba(255,255,255,.42),rgba(255,255,255,.03));filter:blur(4px);pointer-events:none}
        .booking-page .alef-pole-cap{position:absolute;z-index:4;left:-3px;width:calc(100% + 6px);height:31px;border-radius:50%;background:linear-gradient(180deg,#fff 0%,#aeb9c7 12%,#f8fafc 28%,#667487 58%,#f3f6fa 76%,#697789 100%);box-shadow:0 6px 12px rgba(0,0,0,.45),inset 0 2px 4px #fff,inset 0 -3px 4px rgba(12,20,32,.5)}
        .booking-page .alef-pole-cap-top{top:4px}.booking-page .alef-pole-cap-bottom{bottom:4px}
        .booking-page .alef-pole-reflection{position:absolute;z-index:5;inset:24px 25px;width:11px;border-radius:50%;background:linear-gradient(90deg,rgba(255,255,255,.76),rgba(255,255,255,.08));filter:blur(2px);pointer-events:none}
        .booking-page .alef-pole-side-copy{position:absolute;right:8%;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:12px;text-align:right;color:#e5edf6;text-shadow:0 2px 18px rgba(0,0,0,.42)}
        .booking-page .alef-pole-side-copy span{font:9px ui-monospace,monospace;letter-spacing:.22em;color:#a9bfd7}
        .booking-page .alef-pole-side-copy b{font-size:clamp(20px,3vw,30px);font-weight:800;letter-spacing:-.04em}
        .booking-page .alef-pole-side-copy small{font:9px ui-monospace,monospace;letter-spacing:.18em;color:#8298b1}
        .booking-page .alef-pole-floor-glow{position:absolute;left:12%;right:12%;bottom:22px;height:2px;background:linear-gradient(90deg,transparent,rgba(210,222,238,.5),transparent);box-shadow:0 0 28px 8px rgba(65,111,158,.18)}
        @keyframes alef-pole-spin{from{background-position:0 0}to{background-position:0 196px}}
        @keyframes alef-edge-turn{to{--alef-edge-angle:360deg}}
        @media(prefers-reduced-motion:reduce){.booking-page .alef-pole-stripes,.booking-page .alef-barber-visual:before{animation:none}}

        .booking-page .booking-shell > div:has(> label) { padding:1rem; border:1px solid rgba(148,163,184,.13); border-radius:1.35rem; background:linear-gradient(145deg,rgba(255,255,255,.035),rgba(255,255,255,.012)); box-shadow:0 10px 28px rgba(0,0,0,.10); }
        .booking-page.theme-light .booking-shell > div:has(> label) { background:linear-gradient(145deg,#fff,#f8f9fc); border-color:#e8ebf2; box-shadow:0 10px 28px rgba(31,41,65,.045); }
        .booking-page .booking-shell input:not([type=checkbox]):not([type=radio]), .booking-page .booking-shell select, .booking-page .booking-shell textarea { border-radius: .9rem; min-height:2.7rem; }
        .booking-page .booking-shell button:not(:disabled):hover { filter:brightness(1.08); }
        .booking-page .booking-shell button:disabled { cursor:not-allowed; }
        .booking-page .alef-hero button { backdrop-filter:blur(12px); }
        .booking-page .booking-shell:before { content:""; position:absolute; inset:0 0 auto; height:2px; background:linear-gradient(90deg,transparent,#f5c451,#ec4899,#8b5cf6,transparent); opacity:.85; pointer-events:none; }
        .booking-page .booking-shell > * { position:relative; }
        .booking-page .booking-shell [class~="text-[10px]"] { font-size:9px!important; }
        .booking-page .booking-shell [class~="text-[11px]"] { font-size:10px!important; }
        .booking-page .booking-shell .text-xs { font-size:11px!important; line-height:1.65!important; }
        .booking-page .booking-shell .text-sm { font-size:13px!important; }
        .booking-page .booking-shell .text-base { font-size:15px!important; }
        .booking-page .booking-shell input, .booking-page .booking-shell button { letter-spacing:normal; }
        .booking-page .booking-shell button { transition:transform .22s ease, box-shadow .22s ease, border-color .22s ease, background-color .22s ease; }
        .booking-page .contact-card { color:#fff!important; }
        .booking-page .contact-card * { box-sizing:border-box; }
        .booking-page .booking-shell button:active { transform:scale(.985); }
        .booking-page .booking-shell input:focus { outline:none; border-color:#d6a936; box-shadow:0 0 0 3px rgba(214,169,54,.13); }
        .booking-page.theme-light .booking-shell .text-slate-100:not(button *):not(a *) { color:#202536!important; }
        .booking-page.theme-light .booking-shell .text-slate-200:not(button *):not(a *) { color:#394256!important; }
        .booking-page.theme-light .booking-shell .text-slate-300:not(button *):not(a *) { color:#536078!important; }
        .booking-page.theme-light .booking-shell .text-slate-400:not(button *):not(a *) { color:#68748a!important; }
        .booking-page.theme-light .booking-shell h1 { color:#202536!important; background:none!important; -webkit-text-fill-color:#202536!important; text-shadow:none!important; }
        .booking-page.theme-light .booking-shell { border-color:#e5e7ef!important; box-shadow:0 24px 70px rgba(31,41,65,.10), inset 0 1px 0 rgba(255,255,255,.95)!important; }
        .booking-page.theme-light .booking-shell:before { background:linear-gradient(90deg,transparent,#c99b35,#d66a9b,#8870cf,transparent); opacity:1; }
        .booking-page.theme-light .booking-shell .border-b { border-color:#e8eaf0!important; }
        .booking-page.theme-light .booking-shell .bg-blue-500\/10 { background:rgba(59,130,246,.08)!important; }
        .booking-page.theme-light .booking-shell .bg-slate-800\/60 { background:#f1f3f8!important; }
        .booking-page.theme-light .booking-shell .text-slate-600 { color:#657087!important; }
        .booking-page.theme-light .booking-shell .bg-slate-950:not(button):not(a) { background:#f1f5f9!important; }
        .booking-page.theme-light .booking-shell .bg-slate-900:not(button):not(a) { background:#fff!important; }
        .booking-page.theme-light .booking-shell .border-slate-800 { border-color:#e2e8f0!important; }
        .booking-page.theme-light .booking-shell .border-slate-700 { border-color:#dbe2ec!important; }
        .booking-page.theme-light .booking-shell .bg-slate-800\/60 { background:#f1f5f9!important; }
        @media (min-width:768px) { .booking-page .booking-shell { backdrop-filter:blur(18px); } }
        @media (max-width:640px) { .booking-page { padding-bottom:24px; } .booking-page .booking-shell { border-radius:26px; } }
      `}</style>
      <div className="pointer-events-none fixed inset-0 overflow-hidden"><div className={`absolute -top-40 -right-32 w-96 h-96 rounded-full blur-[120px] ${isDark ? 'bg-fuchsia-600/10' : 'bg-violet-300/25'}`}/><div className={`absolute top-[35%] -left-40 w-96 h-96 rounded-full blur-[130px] ${isDark ? 'bg-amber-500/10' : 'bg-amber-200/30'}`}/><div className={`absolute bottom-0 right-1/3 w-96 h-72 rounded-full blur-[130px] ${isDark ? 'bg-violet-600/10' : 'bg-pink-200/20'}`}/></div>
      {!isStandalone && (
        <button
          type="button"
          onClick={() => { void installApp(); }}
          aria-label="نصب اپلیکیشن الف"
          className="fixed bottom-[88px] left-3 sm:bottom-6 sm:left-6 z-[95] inline-flex items-center gap-1.5 rounded-full border border-slate-400/25 bg-slate-950/90 px-3 py-2 text-[10px] font-bold text-slate-100 shadow-lg shadow-black/25 backdrop-blur-xl transition hover:border-slate-300/50 hover:bg-slate-900 active:scale-95"
        >
          <Download className="h-3.5 w-3.5 text-slate-300" />
          <span>نصب اپ</span>
        </button>
      )}

      
      {toast && typeof document !== 'undefined' && createPortal((
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/75 backdrop-blur-md px-5 py-8 animate-fadeIn"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setToast(null); }}
        >
          <section
            role={toast.type === 'error' ? 'alertdialog' : 'dialog'}
            aria-modal="true"
            aria-live="assertive"
            aria-labelledby="alef-message-title"
            className={`relative w-full max-w-sm overflow-hidden rounded-[1.7rem] border p-5 text-center shadow-[0_28px_100px_rgba(0,0,0,.7)] ring-1 ring-white/10 animate-fadeIn ${
              toast.type === 'error'
                ? 'border-rose-400/35 bg-gradient-to-b from-[#321a28] via-[#171522] to-[#0b1020] text-white'
                : 'border-emerald-400/30 bg-gradient-to-b from-[#12352f] via-[#101d28] to-[#0b1020] text-white'
            }`}
          >
            <div className={`mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl border ${
              toast.type === 'error' ? 'border-rose-300/25 bg-rose-400/10 text-rose-300' : 'border-emerald-300/25 bg-emerald-400/10 text-emerald-300'
            }`}>
              {toast.type === 'error' ? <AlertTriangle className="h-7 w-7"/> : <CheckCircle2 className="h-7 w-7"/>}
            </div>
            <h3 id="alef-message-title" className="mb-2 text-base font-black">{toast.type === 'error' ? 'نیاز به توجه' : 'عملیات انجام شد'}</h3>
            <p className="text-sm leading-7 text-slate-200 break-words">{toast.msg}</p>
            <button
              type="button"
              autoFocus
              onClick={() => setToast(null)}
              className={`mt-5 w-full rounded-xl py-3 text-sm font-black transition active:scale-[.98] ${
                toast.type === 'error' ? 'bg-rose-500 text-white hover:bg-rose-400' : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
              }`}
            >متوجه شدم</button>
          </section>
        </div>
      ), document.body)}

      {/* صفحه پرداخت تیکارت */}
      {customInvoice && typeof document !== 'undefined' && createPortal((
        <div
          className="fixed inset-0 z-[9999] bg-[#020617]/90 backdrop-blur-2xl flex items-center justify-center px-3 py-[max(12px,env(safe-area-inset-top))] pb-[max(12px,env(safe-area-inset-bottom))] animate-fadeIn"
          role="presentation"
          data-alef-payment-modal="true"
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="alef-payment-dialog-title"
            style={{ maxHeight: 'calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 20px)', WebkitOverflowScrolling: 'touch' }}
            className="relative w-full max-w-md overflow-x-hidden overflow-y-auto overscroll-contain bg-gradient-to-b from-[#111b31] via-slate-900 to-[#070d1b] border border-amber-300/35 text-white rounded-[1.4rem] p-3 sm:p-5 shadow-[0_30px_120px_rgba(0,0,0,0.8),0_0_45px_rgba(212,175,55,0.10)] space-y-2.5 ring-1 ring-white/10"
          >
            <button type="button" aria-label="بستن پنجره پرداخت" onClick={() => setCustomInvoice(null)} className="absolute top-3.5 left-3.5 p-2.5 text-slate-300 hover:text-white rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 transition z-30">
              <X className="w-4 h-4" />
            </button>

            <div className="sticky top-0 z-20 -mx-3 -mt-3 sm:-mx-5 sm:-mt-5 px-3 sm:px-5 pt-2.5 sm:pt-4 pb-2 bg-slate-900/95 backdrop-blur-xl border-b border-white/[0.07] rounded-t-[1.65rem]">
              <div className="flex items-center justify-between gap-3 pr-9">
                <div className="text-right min-w-0">
                  <span className="text-[10px] sm:text-[11px] bg-amber-400/10 text-amber-300 border border-amber-300/20 px-3 py-1 rounded-full font-black inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5" /> پرداخت امن کارت‌به‌کارت
                  </span>
                  <h3 id="alef-payment-dialog-title" className="text-xs font-bold text-slate-300 mt-2 truncate">فاکتور پرداخت · <span className="font-mono text-white font-black">{customInvoice.tracking_code}</span></h3>
                </div>
                <span className="shrink-0 w-9 h-9 rounded-xl bg-amber-400/10 border border-amber-300/20 grid place-items-center text-amber-300"><CreditCard className="w-4 h-4" /></span>
              </div>
            </div>

            <PaymentTimer expiresAt={customInvoice.expires_at} onExpire={() => { showToast('مهلت نگه‌داشت موقت نوبت تمام شد؛ اگر پرداختی انجام نشده باشد، زمان دوباره آزاد می‌شود.', 'error'); setCustomInvoice(null); try { sessionStorage.removeItem('alef_pending_payment'); } catch {} void loadData(); }} />

            <div className="bg-gradient-to-br from-slate-950 to-slate-900 p-3 sm:p-4 rounded-2xl border border-amber-400/15 text-center space-y-2.5 shadow-inner">
              <div className="space-y-1">
                <span className="text-[11px] text-slate-400 block font-medium">مبلغ دقیق قابل واریز (با رقم یکتا):</span>
                <div className="text-2xl sm:text-3xl font-black text-amber-300 font-mono tracking-tight drop-shadow-[0_0_18px_rgba(251,191,36,0.16)]">
                  {customInvoice.unique_amount_toman?.toLocaleString('fa-IR')} <span className="text-xs font-normal text-slate-300">تومان</span>
                </div>
                <div className="text-sm font-bold text-emerald-400 font-mono">
                  معادل {(customInvoice.unique_amount_toman * 10)?.toLocaleString('fa-IR')} ریال
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800">
                <button onClick={() => { navigator.clipboard.writeText(String(customInvoice.unique_amount_toman)); showToast('تومان کپی شد ✓', 'success'); }} className="bg-slate-800 hover:bg-slate-700 text-slate-200 py-2 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5">
                  <Copy className="w-3.5 h-3.5 text-amber-400" /> کپی تومان
                </button>
                <button onClick={() => { navigator.clipboard.writeText(String(customInvoice.unique_amount_toman * 10)); showToast('ریال کپی شد ✓', 'success'); }} className="bg-slate-800 hover:bg-slate-700 text-slate-200 py-2 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5">
                  <Copy className="w-3.5 h-3.5 text-emerald-400" /> کپی ریال
                </button>
              </div>
            </div>

            <div className="bg-gradient-to-br from-blue-950/80 via-slate-900 to-slate-950 p-3 sm:p-3.5 rounded-2xl border border-blue-400/20 space-y-2.5 shadow-inner">
              <div className="flex justify-between items-center text-xs text-blue-300">
                <span>شماره کارت مقصد ({customInvoice.bank_name}):</span>
                <span className="font-bold text-white">{customInvoice.card_holder}</span>
              </div>
              <div className="font-mono text-lg sm:text-xl font-black tracking-widest text-white text-center py-1.5 bg-black/40 rounded-xl border border-blue-500/20">
                {customInvoice.card_number}
              </div>
              <button onClick={() => { navigator.clipboard.writeText(customInvoice.card_number); showToast('شماره کارت کپی شد ✓', 'success'); }} className="w-full bg-blue-600 hover:bg-blue-500 text-white text-xs py-2.5 rounded-xl font-bold transition flex items-center justify-center gap-2">
                <Copy className="w-4 h-4" /> کپی شماره کارت
              </button>
            </div>

            <div className="bg-emerald-500/10 border border-emerald-500/30 p-2.5 rounded-xl flex items-center gap-2.5 text-right">
              <RefreshCw className="w-5 h-5 text-emerald-400 animate-spin shrink-0" />
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-emerald-300">در انتظار تأیید خودکار واریز...</p>
                <p className="text-[10px] text-slate-300 leading-5">پس از واریز دقیق مبلغ بالا، چند ثانیه صبر کنید؛ نوبت شما به صورت خودکار تأیید و رسید صادر می‌شود.</p>
              </div>
            </div>

            <button onClick={() => { void checkCurrentPayment(true); }} className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-black transition flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4" /> بررسی وضعیت پرداخت
            </button>
            <p className="text-[10px] text-slate-400 text-center">وضعیت پرداخت به‌صورت خودکار بررسی می‌شود؛ پس از تأیید درگاه، رسید موفقیت بدون نیاز به کلیک نمایش داده خواهد شد.</p>
            <button onClick={() => setCustomInvoice(null)} className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition">
              بستن صفحه پرداخت
            </button>
          </section>
        </div>
      ), document.body)}

      {/* رسید کامل موفقیت با دکمه اسکرین‌شات */}
      {receipt && (
        <div className="fixed inset-0 z-[120] bg-black/85 backdrop-blur-xl flex items-center justify-center p-4 animate-fadeIn">
          <div className="max-w-md w-full bg-slate-900 border border-emerald-500/40 text-white rounded-3xl p-5 sm:p-6 shadow-2xl space-y-3.5 text-center max-h-[92vh] overflow-y-auto">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9 text-emerald-400" />
            </div>

            <div className="space-y-1">
              <h3 className="text-lg font-black text-white">پرداخت با موفقیت تأیید شد!</h3>
              <p className="text-xs text-emerald-300 font-black">نوبت شما با موفقیت قطعی و ثبت نهایی شد ✓</p>
              <p className="text-[11px] text-emerald-300 font-bold">
                {getFirstName(receipt.customer_name)} عزیز، نوبت شما در {salon.name || 'سالن پیرایش الف'} ثبت نهایی شد.
              </p>
            </div>

            <div className="p-3 bg-amber-500/15 border border-amber-500/40 rounded-2xl text-xs text-amber-200 font-bold flex items-center justify-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
              <span>لطفاً هنگام مراجعه به سالن، این رسید را نشان دهید.</span>
            </div>

            <div className="text-xs space-y-2.5 bg-slate-950/90 border border-slate-800 p-4 rounded-2xl text-right">
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">نام مشتری:</span>
                <span className="font-bold text-white">{receipt.customer_name}</span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">شماره تماس:</span>
                <span className="font-mono text-slate-200" dir="ltr">{receipt.customer_phone}</span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">آرایشگر:</span>
                <span className="font-bold text-blue-400">{receipt.operator_name}</span>
              </div>
              <div className="flex justify-between items-start gap-3 pb-2 border-b border-slate-800/80">
                <span className="text-slate-400 shrink-0">خدمات انتخابی:</span>
                <span className="font-bold text-slate-100 text-left">
                  {(receipt.services || []).join('، ') || 'خدمات سالن'}
                </span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">تاریخ نوبت:</span>
                <span className="font-mono font-bold text-white">{receipt.date}</span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">ساعت رزرو:</span>
                <span className="font-mono font-bold text-emerald-400">
                  {receipt.start_time}{receipt.end_time ? ` الی ${receipt.end_time}` : ''}
                  {receipt.duration ? ` (${formatDuration(Number(receipt.duration))})` : ''}
                </span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-slate-800/80">
                <span className="text-slate-400">مبلغ پرداختی:</span>
                <span className="font-mono font-black text-emerald-400">
                  {Number(receipt.amount || 0).toLocaleString('fa-IR')} تومان
                </span>
              </div>
              <div className="flex justify-between items-center pt-0.5">
                <span className="text-slate-400">کد پیگیری نوبت:</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(String(receipt.ref_id || receipt.id));
                    showToast('کد پیگیری کپی شد ✓', 'success');
                  }}
                  className="inline-flex items-center gap-1.5 font-mono font-black text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 rounded-lg hover:bg-amber-500/20 transition"
                >
                  <span>{receipt.ref_id || receipt.id}</span>
                  <Copy className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="p-3.5 bg-blue-500/10 border border-blue-500/30 rounded-2xl text-[11px] text-blue-200 text-right space-y-1.5 leading-5">
              <p className="font-bold text-blue-300 flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5" /> نکات مهم حضور در {salon.name || 'سالن الف'}:
              </p>
              <p>• لطفاً حداقل ۱۵ دقیقه زودتر از ساعت رزرو در سالن حضور داشته باشید.</p>
              {salon.arrival_rule && <p>• {salon.arrival_rule}</p>}
              <p>• اگر زمان نوبت بگذرد و شما مراجعه نکرده باشید، نوبت از دست‌رفته محسوب می‌شود و سالن تعهدی برای نگه‌داشتن آن یا جابه‌جایی نوبت‌های بعدی ندارد.</p>
              <p>• برای دریافت خدمات پس از ازدست‌رفتن نوبت، باید با آرایشگر هماهنگ کنید و در اولین زمان خالی بعدی مراجعه کنید.</p>
              <p>• {salon.cancellation_rule || 'برای تغییر ساعت یا خدمات، از قبل با سالن هماهنگ کنید و کد پیگیری را نزد خود نگه دارید.'}</p>
              {salonAddress && <p>• نشانی: {salonAddress}</p>}
            </div>

            <button
              type="button"
              onClick={downloadReceiptScreenshot}
              disabled={isSavingReceipt}
              className="w-full py-3 bg-gradient-to-l from-amber-400 to-yellow-500 hover:from-amber-300 hover:to-yellow-400 text-slate-950 rounded-xl text-xs font-black shadow-lg shadow-amber-500/20 transition flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              {isSavingReceipt ? 'در حال آماده‌سازی تصویر...' : 'ذخیره تصویر رسید (اسکرین‌شات)'}
            </button>

            {db.bale_bot_username && <a href={`https://ble.ir/${String(db.bale_bot_username).replace(/^@/, '')}`} target="_blank" rel="noopener noreferrer" className="w-full py-2.5 bg-sky-900/70 hover:bg-sky-800 text-sky-100 border border-sky-500/30 rounded-xl text-xs font-black transition flex items-center justify-center gap-2"><MessageCircle className="w-4 h-4" />ورود به ربات بله و اشتراک‌گذاری مخاطب</a>}
            <button type="button" onClick={connectReceiptToBale} disabled={baleLinkLoading} className="w-full py-3 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white rounded-xl text-xs font-black transition flex items-center justify-center gap-2">
              <MessageCircle className="w-4 h-4" />
              {baleLinkLoading ? 'در حال اتصال...' : 'ارسال پیام تأیید و اتصال به بله'}
            </button>
            <p className="text-[10px] text-slate-400 leading-5">برای دریافت خودکار رسید و یادآوری‌ها، ربات رسمی بله را باز کن و دکمه «اشتراک‌گذاری شماره تماس من» را بزن. با تطبیق شماره‌ای که هنگام رزرو وارد کردی، این نوبت و رزروهای بعدی به حساب بله وصل می‌شوند.</p>

            <div className="grid grid-cols-2 gap-2.5">
              <button onClick={copyAppointmentText} className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5">
                <Copy className="w-3.5 h-3.5 text-amber-400" />
                {copiedNote ? 'کپی شد ✓' : 'کپی مشخصات نوبت'}
              </button>
              <button onClick={() => { setReceipt(null); setSelectedStartTime(null); loadData(); }} className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black transition">
                رزرو نوبت جدید
              </button>
            </div>
          </div>
        </div>
      )}

      {/* مدال لغو نوبت مشتری */}
      {showCancelModal && (
        <div className="fixed inset-0 z-[120] bg-black/80 backdrop-blur-xl flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-slate-900 border border-rose-500/30 text-white rounded-3xl p-6 shadow-2xl space-y-4 relative">
            <button onClick={() => { setShowCancelModal(false); setCancelSuccessData(null); setCancelRefInput(''); setCancelPhoneInput(''); }} className="absolute top-4 left-4 p-2 text-slate-400 hover:text-white"><X className="w-4 h-4" /></button>
            {!cancelSuccessData ? (
              <form onSubmit={handleCustomerCancelBooking} className="space-y-4">
                <h3 className="text-sm font-black text-white">لغو نوبت رزرو شده</h3>
                <input type="text" required placeholder="کد رهگیری (مثلاً TCO-...)" value={cancelRefInput} onChange={(e) => setCancelRefInput(e.target.value)} className="w-full bg-slate-950 border border-slate-700 text-white text-xs p-3 rounded-xl font-mono text-center uppercase focus:outline-none" />
                <input type="tel" required inputMode="numeric" autoComplete="tel" placeholder="شماره موبایلی که هنگام رزرو ثبت کردی" value={cancelPhoneInput} onChange={(e) => setCancelPhoneInput(e.target.value)} className="w-full bg-slate-950 border border-slate-700 text-white text-xs p-3 rounded-xl text-center focus:outline-none" />
                <button type="submit" disabled={isCanceling} className="w-full py-3 bg-rose-600 hover:bg-rose-500 text-white font-black rounded-xl text-xs transition">
                  {isCanceling ? 'در حال بررسی...' : 'استعلام و لغو نوبت'}
                </button>
              </form>
            ) : (
              <div className="space-y-4 text-center">
                <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
                <h3 className="text-sm font-black">نوبت با موفقیت لغو شد</h3>
                <p className="text-xs leading-7 text-slate-300">{cancelSuccessData.refund_status === 'PENDING_MANUAL_REVIEW' ? 'نوبت لغو شد؛ بازپرداخت وجه به‌صورت خودکار انجام نشده است. برای بررسی و پیگیری بازپرداخت با سالن تماس بگیرید.' : 'نوبت لغو شد.'}<br/><br/><span className="font-mono text-emerald-400">{cancelSuccessData.operator_phone}</span></p>
                <button onClick={() => { setShowCancelModal(false); setCancelSuccessData(null); setCancelRefInput(''); }} className="w-full py-2.5 bg-slate-800 text-slate-200 hover:bg-slate-700 rounded-xl text-xs font-bold transition">بستن</button>
              </div>
            )}
          </div>
        </div>
      )}

      {showThemePanel && (
        <div className="alef-theme-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowThemePanel(false); }}>
          <section className="alef-theme-dialog" role="dialog" aria-modal="true" aria-labelledby="alef-theme-title">
            <div className="alef-theme-dialog-head">
              <div><span className="alef-theme-kicker">YOUR PERSONAL EXPERIENCE</span><h2 id="alef-theme-title">ظاهر دلخواه شما</h2><p>در حالت پیش‌فرض، ظاهر اختصاصی آرایشگر نمایش داده می‌شود؛ انتخاب شما فقط روی همین دستگاه اعمال می‌شود.</p></div>
              <button type="button" className="alef-theme-close" onClick={() => setShowThemePanel(false)} aria-label="بستن"><X size={19}/></button>
            </div>
            <div className="alef-theme-options">
              {([{id:'silver',label:'نقره‌ای',sub:'Midnight Silver',color:'#CBD5E1'},{id:'gold',label:'طلایی',sub:'Obsidian Gold',color:'#C8A46D'},{id:'copper',label:'مسی',sub:'Copper Atelier',color:'#B86B43'},{id:'emerald',label:'زمردی',sub:'Emerald Club',color:'#9EBD8B'},{id:'ivory',label:'روشن',sub:'Ivory Editorial',color:'#E7DCC7'}] as const).map((theme) => (
                <button key={theme.id} type="button" className={`alef-theme-option ${effectiveAccent === theme.id ? 'is-active' : ''}`} onClick={() => setCurrentCustomerTheme({ accent: theme.id })}>
                  <i style={{background:theme.color}}/><span><b>{theme.label}</b><small>{theme.sub}</small></span>{effectiveAccent === theme.id && <CheckCircle2 size={18}/>}
                </button>
              ))}
            </div>
            <div className="alef-theme-mode"><span>حالت نمایش</span><div><button type="button" className={effectiveMode === 'dark' ? 'active' : ''} onClick={() => setCurrentCustomerTheme({ mode: 'dark' })}><Moon size={15}/> تاریک</button><button type="button" className={effectiveMode === 'light' ? 'active' : ''} onClick={() => setCurrentCustomerTheme({ mode: 'light' })}><Sun size={15}/> روشن</button></div></div>
            <div className="alef-theme-dialog-actions"><button type="button" className="alef-theme-reset" onClick={resetCurrentCustomerTheme}>{hasSelectedBarber ? 'بازگشت به تم آرایشگر' : 'بازگشت به ظاهر پیش‌فرض سایت'}</button><button type="button" className="alef-theme-save" onClick={() => setShowThemePanel(false)}>اعمال ظاهر</button></div>
          </section>
        </div>
      )}

      <section id="top" className="alef-platform alef-simple-header" aria-label="الف باربر">
        <header className="alef-platform-nav">
          <a href="#top" className="alef-brand-lockup"><span className="alef-brand-symbol">الف</span><span><b>{salon.name || 'الف باربر'}</b><small>STUDIO · رزرو آنلاین</small></span></a>
          <nav className="alef-desktop-links" aria-label="ناوبری اصلی">
            <a href="#services">خدمات</a><a href="#team">آرایشگران</a><a href="#gallery">نمونه‌کارها</a><a href="#about">درباره ما</a>
          </nav>
          <div className="alef-header-actions">
            <button type="button" className="alef-theme-toggle alef-theme-open" onClick={() => setShowThemePanel(true)} aria-label="تنظیم ظاهر صفحه"><Sparkles size={16}/><span>ظاهر</span></button>
            <button type="button" className="alef-theme-toggle" onClick={toggleClientTheme} aria-label={isDark ? 'فعال‌کردن تم روشن' : 'فعال‌کردن تم تیره'}>
              {isDark ? <Sun size={17}/> : <Moon size={17}/>}<span>{isDark ? 'روشن' : 'تیره'}</span>
            </button>
            <a className="alef-nav-cta" href="#booking-start">رزرو نوبت <ArrowUpLeft size={16}/></a>
          </div>
        </header>
      </section>
      <section className="alef-editorial-hero" aria-labelledby="alef-hero-title">
        <div className="alef-hero-copy">
          <span className="alef-eyebrow"><i/> تجربه‌ای دقیق، آرام و شخصی</span>
          <h1 id="alef-hero-title">استایل شما،<br/><em>امضای شماست.</em></h1>
          <p>{salon.tagline || 'در استودیوی الف، جزئیات با دقت انتخاب می‌شوند؛ از مشاوره تا آخرین لمس استایل.'}</p>
          <div className="alef-hero-actions">
            <a href="#booking-start" className="alef-primary-cta">انتخاب زمان و رزرو <ArrowUpLeft size={17}/></a>
            <a href="#gallery" className="alef-text-link">دیدن نمونه‌کارها <ArrowLeft size={15}/></a>
          </div>
          <div className="alef-hero-meta"><span><b>{!isDataLoaded ? '…' : dataLoadError ? '—' : availableBarbers.length.toLocaleString('fa-IR')}</b> متخصص فعال</span><i/><span><b>{!isDataLoaded ? '…' : dataLoadError ? '—' : (db.services || []).length.toLocaleString('fa-IR')}</b> خدمت قابل رزرو</span><i/><span>رزرو آنلاین، بدون تماس</span></div>
        </div>
        <div className="alef-hero-visual alef-barber-visual" aria-label="هویت بصری استودیوی پیرایش مردانه الف">
          <div className="alef-pole-backlight" aria-hidden="true"/>
          <div className="alef-pole-scene" role="img" aria-label="میله کلاسیک آرایشگاه با نوارهای قرمز، سفید و آبی در حال چرخش">
            <div className="alef-pole-cap alef-pole-cap-top"/>
            <div className="alef-pole-cylinder"><div className="alef-pole-stripes"/></div>
            <div className="alef-pole-cap alef-pole-cap-bottom"/>
            <div className="alef-pole-reflection"/>
          </div>
          <div className="alef-pole-side-copy"><span>BARBER SHOP · EST. ALEF</span><b>هنر پیرایش مردانه</b><small>PRECISION · STYLE · DETAIL</small></div>
          <div className="alef-pole-floor-glow" aria-hidden="true"/>
        </div>
      </section>
      <div className="alef-trust-strip" aria-label="ویژگی‌های خدمات">
        <span><b>01</b> انتخاب آزادانه خدمات</span><span><b>02</b> مشاهده زمان‌های خالی</span><span><b>03</b> تأیید و پیگیری آنلاین</span><span><b>04</b> یادآوری از طریق بله</span>
      </div>

      {showWelcome && (
        <div className="alef-welcome-backdrop" role="dialog" aria-modal="true" aria-labelledby="alef-welcome-title">
          <div className="alef-welcome-card">
            <div className="alef-welcome-mark">الف</div>
            <span className="alef-welcome-overline">ALEF BARBER STUDIO</span>
            <h2 id="alef-welcome-title">خوش آمدید</h2>
            <p>برای انتخاب آرایشگر، خدمات و زمان دلخواهتان، نوبت خود را به‌سادگی ثبت کنید.</p>
            <button type="button" className="alef-welcome-primary" onClick={() => { setShowWelcome(false); setTimeout(() => document.getElementById('booking-start')?.scrollIntoView({behavior:'smooth',block:'start'}), 120); }}>
              شروع نوبت‌دهی <ArrowUpLeft size={17}/>
            </button>
            {!isStandalone && <button type="button" onClick={() => { void installApp(); }} className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-slate-400/25 bg-slate-500/10 px-3 py-2 text-[10px] font-bold text-current/80 transition hover:bg-slate-500/15">
              <Download className="h-3.5 w-3.5"/> نصب اپلیکیشن
            </button>}
            <button type="button" className="alef-welcome-secondary" onClick={() => setShowWelcome(false)}>فعلاً فقط مشاهده می‌کنم</button>
          </div>
        </div>
      )}

      {/* فرم اصلی رزرو */}
      <div id="booking-start" className={`booking-shell max-w-3xl w-full ${isDark ? 'bg-[#111116]/95 border-white/10' : 'bg-white border-slate-200'} backdrop-blur-2xl border rounded-[2rem] p-4 sm:p-7 lg:p-9 space-y-6 sm:space-y-8 shadow-[0_25px_100px_rgba(0,0,0,.55)] relative z-10 mb-6`} dir="rtl">
        <div className={`alef-hero space-y-3 border-b ${isDark ? 'border-slate-800' : 'border-slate-200'} pb-5`}>
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-black bg-blue-500/10 text-blue-500 border border-blue-500/20">
                <Sparkles className="w-3.5 h-3.5" /> نوبت‌دهی آنلاین
              </div>

              <button
                type="button"
                onClick={loadData}
                className={`p-2 rounded-xl border transition flex items-center gap-1 text-xs font-bold bg-slate-800/60 hover:bg-slate-800 text-slate-300 border-slate-700`}
                title="بروزرسانی وضعیت نوبت‌ها"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
                <span className="text-[11px]">بروزرسانی</span>
              </button>

              <button
                type="button"
                onClick={() => setShowCancelModal(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/25 transition ml-1"
                title="لغو نوبت با کد رهگیری"
              >
                <Search className="w-3 h-3" />
                <span>لغو نوبت</span>
              </button>
            </div>

            <button onClick={toggleClientTheme} className={`p-2 rounded-xl border transition flex items-center gap-1 text-xs font-bold ${isDark ? 'bg-slate-800 text-amber-400' : 'bg-slate-100 text-slate-700'}`}>
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
          <div className="text-center space-y-1">
            <h1 className={`text-[1.65rem] sm:text-4xl font-black tracking-tight leading-[1.5] ${isDark ? 'bg-gradient-to-l from-amber-200 via-white to-fuchsia-200 bg-clip-text text-transparent drop-shadow-[0_4px_24px_rgba(216,180,90,.16)]' : 'text-[#202536]'}`}>{db.salon_info?.name || 'سالن پیرایش الف'}</h1>
            <div className={`mx-auto mt-2 h-[3px] w-14 rounded-full ${isDark ? 'bg-gradient-to-r from-fuchsia-500 via-amber-300 to-amber-500' : 'bg-gradient-to-r from-[#b58a32] via-[#d7b35e] to-[#9b78c9]'}`}/>
            <p className={`text-[11px] sm:text-xs ${c.muted} pt-2 leading-6`}>{salon.tagline || 'تجربه‌ای متفاوت از آراستگی؛ نوبتت رو آنلاین رزرو کن'}</p>
          </div>
        </div>

        {/* انتخاب آرایشگر */}
        <div id="team" className="space-y-2.5 alef-section-block">
          <label className={`text-xs font-bold ${c.text} flex items-center gap-1.5`}><User className="w-4 h-4 text-blue-500" /> انتخاب آرایشگر:</label>
          <button
            type="button"
            onClick={() => { setBookingMode('first_available'); setSelectedStartTime(null); setAppliedDiscount(null); setDiscountMsg(null); }}
            className={`w-full rounded-2xl border p-4 text-right transition flex items-center justify-between gap-3 ${bookingMode === 'first_available' ? 'bg-slate-700/70 border-slate-300 text-white ring-2 ring-slate-300/30' : `${c.innerCard} ${c.text}`}`}
          >
            <span className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-xl bg-slate-300/15 flex items-center justify-center"><Zap className="w-5 h-5 text-slate-300" /></span>
              <span><b className="block text-sm">اولین صندلی خالی</b><small className={`block mt-1 text-[10px] ${c.muted}`}>اگر آرایشگر خاصی مدنظرت نیست، نزدیک‌ترین نوبت آزاد را پیدا می‌کنیم.</small></span>
            </span>
            {bookingMode === 'first_available' && <CheckCircle2 className="w-5 h-5 text-emerald-400" />}
          </button>
          {bookingMode === 'first_available' && (
            <div className={`rounded-2xl border p-3 space-y-2 ${c.innerCard}`}>
              <div className="flex items-center justify-between gap-2">
                <b className={`text-xs ${c.text}`}>نزدیک‌ترین زمان‌های آزاد در ۷ روز آینده</b>
                <span className={`text-[10px] ${c.muted}`}>{firstAvailableOptions.length} گزینه</span>
              </div>
              {selectedServiceTitles.length === 0 ? (
                <p className={`text-[11px] ${c.muted}`}>ابتدا حداقل یک خدمت انتخاب کن تا زمان‌های مناسب همه آرایشگرها بررسی شود.</p>
              ) : firstAvailableOptions.length === 0 ? (
                <p className="text-[11px] text-amber-400">برای این خدمات در این روز زمان آزادی پیدا نشد؛ روز دیگری را انتخاب کن یا خدمات را تغییر بده.</p>
              ) : (
                <div className="space-y-2">
                  {firstAvailableOptions.slice(0, 5).map((option: any, index: number) => (
                    <button
                      key={`${option.operator.id}-${option.time}`}
                      type="button"
                      onClick={() => {
                        setBookingMode('first_available');
                        setSelectedDate(option.date);
                        setOperatorId(option.operator.id);
                        setHasSelectedBarber(true);
                        setSelectedServices(option.services.map((service: any) => service.id));
                        setSelectedStartTime(option.time);
                      }}
                      className={`w-full rounded-xl border p-3 text-right flex items-center justify-between gap-3 transition ${Number(operatorId) === Number(option.operator.id) && selectedStartTime === option.time ? 'border-emerald-400 bg-emerald-500/10' : 'border-white/10 bg-black/5 hover:border-slate-400/60'}`}
                    >
                      <span className="min-w-0"><b className={`block text-xs ${c.text}`}>{index === 0 ? 'نزدیک‌ترین نوبت' : 'زمان آزاد'} · {option.operator.name}</b><small className={`block mt-1 text-[10px] ${c.muted}`}>{option.date} · {option.time} تا {option.endTime} · {formatDuration(option.duration)}</small></span>
                      <span className="shrink-0 text-left"><b className={`block text-xs ${c.text}`}>{Number(option.price).toLocaleString('fa-IR')}</b><small className={`text-[9px] ${c.muted}`}>تومان</small></span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {availableBarbers.map((op: any) => {
              const isSelected = hasSelectedBarber && operatorId === op.id;
              return (
                <button key={op.id} type="button" onClick={() => { setBookingMode('specific'); setSelectedStartTime(null); setOperatorId(op.id); setHasSelectedBarber(true); }} className={`p-4 rounded-2xl border text-right transition flex justify-between items-center ${isSelected && bookingMode === 'specific' ? c.buttonSelected : `${c.innerCard} ${c.text}`}`}>
                  <div><span className="text-sm font-black block">{op.name}</span></div>
                  <div className={`w-3.5 h-3.5 rounded-full ${isSelected ? 'bg-white shadow' : 'bg-slate-400'}`}></div>
                </button>
              );
            })}
          </div>
        </div>

        {/* بخش نمونه‌کارهای اختصاصی همان آرایشگر */}
        <div id="gallery" className="space-y-2.5 alef-section-block">
          <label className={`text-xs font-bold ${c.text} flex items-center gap-1.5`}>
            <ImageIcon className="w-4 h-4 text-purple-500" /> نمونه‌کارهای تخصصی {currentOp?.name}:
          </label>
          {currentOpPortfolios.length === 0 ? (
            <p className={`text-xs ${c.muted} text-center py-4 ${c.innerCard} rounded-2xl border`}>
              هنوز نمونه‌کاری برای این آرایشگر ثبت نشده است.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {currentOpPortfolios.map((port: any) => (
                <div key={port.id} className="rounded-2xl overflow-hidden border border-slate-700/60 bg-black/40 shadow group">
                  <div className="w-full h-32 overflow-hidden bg-slate-800">
                    <img src={port.image} alt={port.title} className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
                  </div>
                  <p className="text-[11px] font-bold p-2 text-center truncate text-slate-200">{port.title}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* خدمات */}
        <div id="services" className={`alef-services-panel ${c.innerCard} border rounded-2xl p-4 sm:p-5 space-y-3`}>
          <div className="flex justify-between items-center">
            <label className="text-xs font-bold flex items-center gap-1.5"><Scissors className="w-4 h-4 text-purple-500" /> خدمات اختصاصی:</label>
            <span className="text-[11px] bg-purple-500/15 text-purple-500 border border-purple-500/30 px-2.5 py-0.5 rounded-full font-bold">مجموع: {formatDuration(totalDuration)}</span>
          </div>
          <div className="space-y-2">
            {currentOpServices.map((srv: any) => {
              const isChecked = selectedServices.includes(srv.id);
              return (
                <div key={srv.id} onClick={() => toggleService(srv.id)} className={`p-3.5 rounded-xl border flex justify-between items-center cursor-pointer transition ${isChecked ? 'bg-purple-950/25 border-purple-500 text-white' : `${c.card}`}`}>
                  <div className="flex items-center gap-2.5 text-xs font-bold">
                    <div className={`w-4 h-4 rounded border flex items-center justify-center ${isChecked ? 'bg-purple-600 border-purple-500 text-white' : 'border-slate-400'}`}>
                      {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                    <span>{srv.title}</span>
                  </div>
                  <div className="text-left font-mono">
                    <span className="text-purple-500 font-bold text-xs">+{Number(srv.price).toLocaleString('fa-IR')} ت</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* تقویم */}
        <div className="space-y-2.5">
          <label className={`text-xs font-bold ${c.text} flex items-center gap-1.5`}><Calendar className="w-4 h-4 text-blue-500" /> انتخاب روز:</label>
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {shamsiDays.map((d) => {
              const isSelected = selectedDate === d.date;
              const isDayOff = (db.off_days || []).some((o: any) => o.operator_id === operatorId && o.date === d.date);
              return (
                <button key={d.date} type="button" onClick={() => { setSelectedDate(d.date); setSelectedStartTime(null); }} className={`py-3 px-1 rounded-2xl border text-center transition flex flex-col items-center justify-center relative ${isDayOff ? 'bg-rose-950/20 border-rose-900/40 text-rose-400 opacity-80' : isSelected ? `${c.buttonSelected} scale-105` : `${c.innerCard} ${c.muted}`}`}>
                  <span className="text-[10px] opacity-80">{d.weekday}</span>
                  <span className="font-mono text-sm mt-0.5 font-black">{d.dayNum}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ساعت‌های شروع */}
        <div className="space-y-2.5">
          <label className={`text-xs font-bold ${c.text} flex items-center gap-1.5`}>
            <Clock className="w-4 h-4 text-blue-500" /> ساعت شروع نوبت (حداقل {barberMinAdvanceHours > 0 ? barberMinAdvanceHours + ' ساعت قبل' : 'بدون محدودیت'}):
          </label>
          {isSelectedDateOff ? (
            <div className="py-5 text-center bg-rose-500/10 border border-rose-500/30 rounded-2xl text-rose-400 text-xs font-bold">آرایشگر در این روز حضور ندارد.</div>
          ) : availableStartSlots.length === 0 ? (
            <p className={`py-5 text-center ${c.innerCard} rounded-2xl border ${c.muted} text-xs`}>تایم خالی وجود ندارد.</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              {availableStartSlots.map((slot) => {
                const isSelected = selectedStartTime === slot.time;
                return (
                  <button 
                    key={slot.time} 
                    type="button" 
                    disabled={!slot.available} 
                    onClick={() => setSelectedStartTime(slot.time)} 
                    className={`py-3 px-2 rounded-xl text-xs font-black border flex flex-col items-center justify-center transition ${
                      slot.tooClose 
                        ? 'bg-amber-500/10 border-amber-500/20 text-amber-400 cursor-not-allowed opacity-75' 
                        : !slot.available 
                        ? 'bg-rose-500/10 text-rose-400 cursor-not-allowed line-through' 
                        : isSelected 
                        ? 'bg-emerald-600 border-emerald-500 text-white shadow-lg' 
                        : `${c.innerCard} text-emerald-500`
                    }`}
                  >
                    <span className="font-mono text-sm">{slot.time}</span>
                    <span className="text-[9px] mt-0.5 opacity-90">
                      {slot.tooClose ? `کمتر از ${barberMinAdvanceHours} ساعت` : slot.tooLate ? 'مدت خدمت در شیفت جا نمی‌شود' : !slot.available ? 'رزرو شده' : 'قابل رزرو'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* کد تخفیف */}
        {!isSelectedDateOff && (
          <div className={`${c.innerCard} border p-4 rounded-2xl space-y-2`}>
            <label className={`text-xs font-bold ${c.text} flex items-center gap-1.5`}>
              <Tag className="w-3.5 h-3.5 text-amber-500" /> کد تخفیف:
            </label>
            <form onSubmit={handleApplyDiscount} className="flex gap-2">
              <input
                type="text"
                placeholder="مثال: ALEF20"
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                className={`flex-1 ${c.input} border text-xs p-2.5 rounded-xl uppercase font-mono focus:outline-none`}
              />
              <button
                type="submit"
                className="bg-amber-500 hover:bg-amber-600 text-slate-950 px-4 rounded-xl text-xs font-bold transition"
              >
                اعمال
              </button>
            </form>

          </div>
        )}

        {/* مشخصات مراجع و پرداخت */}
        {selectedStartTime && !isSelectedDateOff && (
          <form onSubmit={handleProceedPayment} className={`${c.innerCard} border p-5 rounded-3xl space-y-4 animate-fadeIn`}>
            <h3 className={`text-xs font-black ${c.text}`}>مشخصات مراجع:</h3>
            <div className="space-y-3">
              <input type="text" required placeholder="نام و نام خانوادگی" value={name} onChange={(e) => setName(e.target.value)} className={`w-full ${c.input} border text-xs p-3 rounded-xl focus:outline-none`} />
              <input type="tel" required inputMode="numeric" maxLength={11} placeholder="شماره موبایل (۰۹۱۲...)" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} className={`w-full ${c.input} border text-xs p-3 rounded-xl font-mono text-center tracking-widest focus:outline-none`} />
            </div>

            <div className={`rounded-2xl border p-3 space-y-2 ${isDark ? 'border-sky-500/30 bg-sky-500/[0.07]' : 'border-sky-200 bg-sky-50'}`}>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input type="checkbox" checked={connectBale} onChange={(e) => setConnectBale(e.target.checked)} className="mt-1 accent-sky-500" />
                <span className="min-w-0">
                  <span className={`block text-xs font-black ${c.text}`}>🤖 اتصال به ربات رسمی بله الف باربر</span>
                  <span className={`block text-[10px] leading-5 mt-1 ${c.muted}`}>رسید پرداخت، تأیید قطعی نوبت و یادآوری‌ها را در بله دریافت کن. بعد از باز شدن ربات، دکمه «اشتراک‌گذاری شماره تماس من» را بزن؛ این کار فقط یک‌بار لازم است.</span>
                </span>
              </label>
              {connectBale && (db.bale_bot_username ? <a href={`https://ble.ir/${String(db.bale_bot_username).replace(/^@/, '')}?start=connect`} target="_blank" rel="noopener noreferrer" className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-black flex items-center justify-center gap-2"><MessageCircle className="w-4 h-4" />ورود به بله و فعال‌سازی یادآوری <ExternalLink className="w-3 h-3" /></a> : <p className="text-[10px] text-amber-500">نام کاربری ربات بله هنوز در تنظیمات سرور ثبت نشده است.</p>)}
            </div>

            <div className={`border-t pt-3 space-y-1.5 text-xs ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
              <div className="flex justify-between">
                <span className={c.muted}>مجموع خدمات:</span>
                <span>{subtotalPrice.toLocaleString('fa-IR')} تومان</span>
              </div>
              {appliedDiscount && (
                <div className="flex justify-between text-amber-500 font-bold">
                  <span>تخفیف ({appliedDiscount.code}):</span>
                  <span>- {discountAmount.toLocaleString('fa-IR')} تومان</span>
                </div>
              )}
              <div className="flex justify-between font-black text-sm pt-1">
                <span>مبلغ نهایی:</span>
                <span className="text-emerald-500 font-mono text-base">{finalPrice.toLocaleString('fa-IR')} تومان</span>
              </div>
            </div>

            <button type="submit" disabled={isSubmitting} className="w-full py-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 text-white font-black rounded-xl text-xs shadow-lg transition flex items-center justify-center gap-2">
              <CreditCard className="w-4 h-4" />
              {isSubmitting ? 'در حال صدور فاکتور...' : `پرداخت کارت‌به‌کارت (${finalPrice.toLocaleString('fa-IR')} تومان)`}
            </button>
          </form>
        )}

        <section id="about" className="alef-about-panel">
          <div><span className="alef-eyebrow"><i/> THE ALEF STANDARD</span><h2>وقت شما ارزشمند است.<br/><em>رزرو هم باید همین‌قدر ساده باشد.</em></h2></div>
          <p>خدمات و زمان‌های در دسترس را شفاف ببینید، چند خدمت را با هم انتخاب کنید و بدون تماس تلفنی درخواست نوبت خود را ثبت کنید. وضعیت پرداخت و تأیید نهایی نیز در همین صفحه قابل پیگیری است.</p>
        </section>
        <section className="alef-membership-strip">
          <div><span>THE LITTLE DETAILS MATTER</span><h2>یک قرار برای رسیدگی به خودتان.</h2><p>با انتخاب زمان مناسب، باقی روز را با خیال راحت برنامه‌ریزی کنید.</p></div>
          <a href="#booking-start">رزرو تجربه الف <ArrowUpLeft size={17}/></a>
        </section>
        <section id="reviews" className="alef-review-note">
          <span className="alef-eyebrow"><i/> A BETTER BOOKING EXPERIENCE</span>
          <h2>از انتخاب تا تأیید،<br/><em>همه‌چیز روشن و قابل پیگیری.</em></h2>
          <div className="alef-review-points"><span><CheckCircle2/> زمان‌های واقعی ثبت‌شده توسط سالن</span><span><CheckCircle2/> محاسبه شفاف هزینه و مدت خدمات</span><span><CheckCircle2/> رسید و کد پیگیری پس از تأیید پرداخت</span></div>
        </section>

        {/* بخش ارتباطی جمع‌وجور؛ کارت‌ها در هر دو تم کنتراست مستقل و ثابت دارند */}
        <section className={`pt-6 sm:pt-7 mt-2 border-t ${isDark ? 'border-white/10' : 'border-slate-200'} space-y-4`}>
          <div className="text-center space-y-1.5">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-bold ${isDark ? 'border-amber-300/20 bg-amber-300/[0.07] text-amber-200' : 'border-amber-500/25 bg-amber-50 text-amber-700'}`}>
              <Sparkles className="w-3 h-3" /> همیشه در دسترس شما
            </span>
            <h2 className={`text-sm sm:text-base font-extrabold tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>ارتباط با سالن</h2>
            <p className={`text-[10px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>راه‌های ارتباطی و مسیریابی</p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
            {salonPhone && <a href={`tel:${salonPhone}`} className="group min-w-0 rounded-xl border border-emerald-400/20 bg-[#111b1a] hover:bg-[#142521] hover:border-emerald-400/45 px-2.5 py-2.5 flex items-center gap-2 transition-all duration-200">
              <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-emerald-400/10 text-emerald-300"><Phone className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">تماس مستقیم</b><small className="block mt-0.5 text-[9px] text-emerald-100/65 truncate" dir="ltr">{salonPhone}</small></span>
            </a>}

            {salonWhatsapp && <a href={`https://wa.me/${String(salonWhatsapp).replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="group min-w-0 rounded-xl border border-green-400/20 bg-[#111b17] hover:bg-[#14251d] hover:border-green-400/45 px-2.5 py-2.5 flex items-center gap-2 transition-all duration-200">
              <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-green-400/10 text-green-300"><MessageCircle className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">واتساپ</b><small className="block mt-0.5 text-[9px] text-green-100/65 truncate">گفت‌وگوی مستقیم</small></span>
            </a>}

            {salonInstagram && <a href={`https://instagram.com/${normalizeInstagram(salonInstagram)}`} target="_blank" rel="noreferrer" className="group min-w-0 rounded-xl border border-pink-400/25 bg-[#20131e] hover:bg-[#2a1728] hover:border-pink-400/50 px-2.5 py-2.5 flex items-center gap-2 transition-all duration-200">
              <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-gradient-to-br from-purple-500 via-pink-500 to-orange-400 text-white"><InstagramSvg className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">اینستاگرام</b><small className="block mt-0.5 text-[9px] text-pink-100/70 truncate" dir="ltr">@{normalizeInstagram(salonInstagram)}</small></span>
            </a>}

            {salonTelegram && <a href={salonTelegram.startsWith('http') ? salonTelegram : `https://t.me/${salonTelegram.replace(/^@/, '')}`} target="_blank" rel="noreferrer" className="group min-w-0 rounded-xl border border-sky-400/20 bg-[#111923] hover:bg-[#142337] hover:border-sky-400/45 px-2.5 py-2.5 flex items-center gap-2 transition-all duration-200">
              <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-sky-400/10 text-sky-300"><MessageCircle className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">تلگرام</b><small className="block mt-0.5 text-[9px] text-sky-100/65 truncate">کانال و پشتیبانی</small></span>
            </a>}

            {salonWebsite && <a href={normalizeUrl(salonWebsite)} target="_blank" rel="noreferrer" className="group min-w-0 rounded-xl border border-amber-300/20 bg-[#1d1a12] hover:bg-[#292316] hover:border-amber-300/45 px-2.5 py-2.5 flex items-center gap-2 transition-all duration-200">
              <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-amber-300/10 text-amber-200"><Globe className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">وب‌سایت</b><small className="block mt-0.5 text-[9px] text-amber-100/65 truncate">سایت رسمی مجموعه</small></span>
            </a>}

            {salonMapUrl && <a href={normalizeUrl(salonMapUrl)} target="_blank" rel="noreferrer" className="group col-span-2 min-w-0 rounded-xl border border-violet-400/25 bg-[#171522] hover:bg-[#201c31] hover:border-violet-300/50 px-3 py-2.5 flex items-center gap-2.5 transition-all duration-200">
              <span className="grid place-items-center w-9 h-9 shrink-0 rounded-lg bg-violet-400/10 text-violet-300"><Navigation className="w-4 h-4"/></span>
              <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-white">مسیریابی و مشاهده آدرس</b><small className="block mt-0.5 text-[9px] text-violet-100/65 truncate">{salonAddress || 'مشاهده موقعیت سالن روی نقشه'}</small></span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0 text-violet-200/80"/>
            </a>}
          </div>

          {salonAddress && <div className={`rounded-xl border px-3 py-2.5 flex items-start gap-2.5 ${isDark ? 'border-white/[0.08] bg-white/[0.035]' : 'border-slate-200 bg-white'}`}>
            <MapPinned className={`w-4 h-4 shrink-0 mt-0.5 ${isDark ? 'text-amber-300' : 'text-amber-600'}`}/>
            <div className="min-w-0"><b className={`block text-[10px] font-bold mb-0.5 ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>نشانی مجموعه</b><p className={`text-[10px] leading-5 break-words ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{salonAddress}</p></div>
          </div>}

          {db.bale_bot_username && <a href={`https://ble.ir/${String(db.bale_bot_username).replace(/^@/, '')}?start=book`} target="_blank" rel="noopener noreferrer" className="group w-full rounded-xl border border-sky-400/25 bg-[#101c2a] hover:bg-[#14283b] hover:border-sky-300/50 px-3 py-3 flex items-center gap-3 transition-all duration-200">
            <span className="grid place-items-center w-9 h-9 shrink-0 rounded-lg bg-sky-400/10 text-sky-300"><MessageCircle className="w-4 h-4"/></span>
            <span className="min-w-0 flex-1"><b className="block text-[11px] font-bold text-sky-100">نوبت‌دهی از طریق ربات بله</b><small className="block mt-0.5 text-[9px] text-sky-100/65">انتخاب آرایشگر، خدمات و ساعت از داخل گفت‌وگو</small></span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0 text-sky-200/80"/>
          </a>}

          <div className={`text-center text-[9px] leading-5 pt-1 ${isDark ? 'text-slate-500' : 'text-slate-500'}`}>
            {salon.footer_text || `© ${currentYear} ${salon.name || 'سالن پیرایش الف'} · تمامی حقوق محفوظ است`}
          </div>
          <div className={`text-center text-[8px] leading-4 tracking-wide ${isDark ? 'text-slate-600' : 'text-slate-400'}`}>
            طراحی و توسعه: امیرمحمد صالحی · <a href="tel:09336616658" dir="ltr" className="hover:text-amber-500 transition-colors">09336616658</a>
          </div>
        </section>
      </div>
      {!customInvoice && !receipt && (
        <div className="alef-mobile-booking-bar">
          <div><small>زمان مناسب خود را انتخاب کنید</small><b>رزرو آنلاین الف</b></div>
          <a href="#booking-start">شروع رزرو <ArrowUpLeft size={16}/></a>
        </div>
      )}

    </main>
  );
}