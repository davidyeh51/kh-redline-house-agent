// =========================================================================
// 高雄紅線找房 AI Agent (R11 高雄車站 ↔ R13 凹子底)
// GitHub Pages 純前端 × Supabase BaaS (僅使用公開 anon key，嚴格搭配 RLS)
// =========================================================================

const SUPABASE_URL = 'https://cowljafosekwvxithwjd.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNvd2xqYWZvc2Vrd3Z4aXRod2pkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg2NTYzODcsImV4cCI6MjA5NDIzMjM4N30.c8YXP7EXDeTOw-mJEmnYZ_DJeZv6Qt6HVDzEf8J2K_I';
const GOOGLE_CLIENT_ID = '383996846126-nnif0oek12u5iat0j61tst9hfsulv2t4.apps.googleusercontent.com';

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let currentRawNonce = '';

// MRT Stations reference coordinates
const MRT_STATIONS = [
  { id: 'R11 高雄車站', name: 'R11 高雄車站', lat: 22.6397, lng: 120.3021, desc: '五鐵共構・新站特區・71期重劃區' },
  { id: 'R12 後驛', name: 'R12 後驛站', lat: 22.6484, lng: 120.3034, desc: '高醫・熱河商圈・2500萬3房平車甜蜜點' },
  { id: 'R13 凹子底', name: 'R13 凹子底站', lat: 22.6571, lng: 120.3031, desc: '農十六特區・森林公園・富邦漢神三館' }
];

// App State
const state = {
  user: null,
  profile: null, // { email, display_name, avatar_url, role: 'admin'|'user', is_active: boolean }
  role: 'user',
  adminUsers: [],
  listings: [],
  reviews: [],
  selectedStation: 'ALL',
  maxPrice: 2500,
  maxWalk: 10,
  maxAge: 5,
  elevatorOnly: true,
  flatParkingOnly: true,
  statusFilter: 'ALL',
  keyword: '',
  sortBy: 'ai_score',
  pkIds: [],
  activeTab: 'listings',
  map: null,
  mapLayerGroup: null,
  radarChart: null,
  cloudGeminiConfigured: false
};

function isAdmin() {
  return state.role === 'admin';
}

// Utilities
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl text-xs font-bold shadow-lg transition ${
    isError ? 'bg-red-700 text-white' : 'bg-slate-900 text-white'
  }`;
  el.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function calcMonthlyPayment(priceWan, ltvPct = 80, years = 30, annualRatePct = 2.3) {
  const principal = priceWan * 10000 * (ltvPct / 100);
  const r = (annualRatePct / 100) / 12;
  const n = years * 12;
  if (r === 0) return Math.round(principal / n);
  return Math.round(principal * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1));
}

function getListingReviews(listingId) {
  return state.reviews.filter(r => r.listing_id === listingId);
}

function getListingScores(listing) {
  const revs = getListingReviews(listing.id);
  if (revs.length > 0) {
    const avg = (k) => +(revs.reduce((s, r) => s + Number(r[k] || 4), 0) / revs.length).toFixed(1);
    const dims = {
      location: avg('score_location'),
      price: avg('score_price'),
      layout: avg('score_layout'),
      parking: avg('score_parking'),
      living: avg('score_living')
    };
    const overall = +((dims.location + dims.price + dims.layout + dims.parking + dims.living) / 5).toFixed(1);
    return { ...dims, overall, count: revs.length, hasFamilyReview: true };
  }
  // Heuristic baseline score if no review yet
  const loc = listing.walk_minutes <= 3 ? 5.0 : listing.walk_minutes <= 6 ? 4.5 : 4.0;
  const price = listing.total_price_wan <= 1900 ? 4.8 : listing.total_price_wan <= 2250 ? 4.4 : 3.9;
  const layout = (listing.layout || '').includes('3房') ? 4.6 : 4.0;
  const park = listing.has_flat_parking ? 4.7 : 2.5;
  const living = listing.mrt_station === 'R13 凹子底' ? 4.9 : listing.mrt_station === 'R12 後驛' ? 4.7 : 4.2;
  const overall = +((loc + price + layout + park + living) / 5).toFixed(1);
  return { location: loc, price, layout, parking: park, living, overall, count: 0, hasFamilyReview: false };
}

function computeAiScore(listing) {
  let score = 70;
  // Walk minutes bonus
  score += Math.max(0, (11 - listing.walk_minutes) * 2.2);
  // Budget headroom bonus
  score += Math.max(-10, ((2500 - listing.total_price_wan) / 100) * 1.6);
  // Age bonus
  score += Math.max(0, (6 - Number(listing.building_age_years)) * 1.5);
  // 3-room bonus for family
  if ((listing.layout || '').includes('3房')) score += 4;
  // Flat parking bonus
  if (listing.has_flat_parking) score += 5;
  // Family review boost
  const s = getListingScores(listing);
  if (s.hasFamilyReview) score += (s.overall - 3.5) * 4;
  if (listing.status === '列為首選') score += 4;
  return Math.min(99, Math.round(score));
}

function getFilteredListings() {
  const kw = state.keyword.trim().toLowerCase();
  const filtered = state.listings.filter(item => {
    if (state.selectedStation !== 'ALL' && item.mrt_station !== state.selectedStation) return false;
    if (item.total_price_wan > state.maxPrice) return false;
    if (item.walk_minutes > state.maxWalk) return false;
    if (Number(item.building_age_years) > state.maxAge) return false;
    if (state.elevatorOnly && item.building_type !== '電梯大樓') return false;
    if (state.flatParkingOnly && !item.has_flat_parking) return false;
    if (state.statusFilter !== 'ALL' && item.status !== state.statusFilter) return false;
    if (kw) {
      const hay = `${item.community_name} ${item.address} ${item.builder || ''} ${item.layout} ${item.mrt_station}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === 'price_asc') return a.total_price_wan - b.total_price_wan;
    if (state.sortBy === 'walk_asc') return a.walk_minutes - b.walk_minutes;
    if (state.sortBy === 'age_asc') return Number(a.building_age_years) - Number(b.building_age_years);
    if (state.sortBy === 'family_desc') return getListingScores(b).overall - getListingScores(a).overall;
    return computeAiScore(b) - computeAiScore(a);
  });

  return filtered;
}

// =========================================================================
// Supabase Data & Auth
// =========================================================================

async function fetchAllData() {
  const badge = document.getElementById('dbStatusBadge');
  try {
    const [listRes, revRes] = await Promise.all([
      sb.from('kh_house_listings').select('*').order('created_at', { ascending: false }),
      sb.from('kh_house_reviews').select('*').order('created_at', { ascending: false })
    ]);

    if (listRes.error) throw listRes.error;
    if (revRes.error) throw revRes.error;

    state.listings = listRes.data || [];
    state.reviews = revRes.data || [];

    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>Supabase 已同步 (${state.listings.length}案)</span>`;
    renderAll();
  } catch (err) {
    console.error('Supabase fetch error:', err);
    badge.className = 'hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-red-50 text-red-700 border border-red-200';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-red-500"></span><span>連線異常</span>`;
    showToast('無法讀取 Supabase 資料：' + err.message, true);
  }
}

async function generateNoncePair() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const rawNonce = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const encoder = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(rawNonce));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashedNonce = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return { rawNonce, hashedNonce };
}

async function handleGoogleCredentialResponse(response) {
  const errBox = document.getElementById('authGateError');
  errBox.classList.add('hidden');
  try {
    const { error } = await sb.auth.signInWithIdToken({
      provider: 'google',
      token: response.credential,
      nonce: currentRawNonce
    });
    if (error) throw error;
    showToast('Google 帳號驗證成功，正在載入家庭決策系統...');
  } catch (err) {
    console.error('Google ID Token login error:', err);
    errBox.innerHTML = `<strong>Google 驗證失敗：</strong>${escapeHtml(err.message)}`;
    errBox.classList.remove('hidden');
    // Regenerate nonce for retry
    initGoogleIdentityButton();
  }
}

async function initGoogleIdentityButton(attempt = 0) {
  const container = document.getElementById('googleSignInBtnContainer');
  const fallbackBtn = document.getElementById('btnGoogleLoginGate');
  if (!container) return;

  if (!window.google || !window.google.accounts || !window.google.accounts.id) {
    if (attempt < 25) {
      setTimeout(() => initGoogleIdentityButton(attempt + 1), 200);
    } else if (fallbackBtn) {
      fallbackBtn.classList.remove('hidden');
    }
    return;
  }

  if (fallbackBtn) fallbackBtn.classList.add('hidden');
  const { rawNonce, hashedNonce } = await generateNoncePair();
  currentRawNonce = rawNonce;

  window.google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: handleGoogleCredentialResponse,
    nonce: hashedNonce,
    use_fedcm_for_prompt: true
  });

  container.innerHTML = '';
  window.google.accounts.id.renderButton(container, {
    theme: 'filled_black',
    size: 'large',
    type: 'standard',
    shape: 'rectangular',
    text: 'signin_with',
    width: 320,
    locale: 'zh_TW'
  });
}

async function signInWithGoogle() {
  if (window.google?.accounts?.id) {
    window.google.accounts.id.prompt();
  } else {
    initGoogleIdentityButton();
  }
}

async function initAuth() {
  // Check URL hash / query for OAuth errors
  const params = new URLSearchParams(window.location.search || window.location.hash.replace(/^#/, '?'));
  const oauthErr = params.get('error_description') || params.get('error');
  if (oauthErr) {
    const errBox = document.getElementById('authGateError');
    errBox.innerHTML = `<strong>Google 登入驗證錯誤：</strong>${escapeHtml(oauthErr)}`;
    errBox.classList.remove('hidden');
  }

  const { data: { session } } = await sb.auth.getSession();
  await handleSessionChange(session);

  sb.auth.onAuthStateChange(async (_event, session) => {
    await handleSessionChange(session);
  });
}

async function handleSessionChange(session) {
  const user = session?.user || null;
  state.user = user;

  const authGate = document.getElementById('authGate');
  const appMain = document.getElementById('appMain');
  const errBox = document.getElementById('authGateError');

  if (!user) {
    state.profile = null;
    state.role = 'user';
    state.listings = [];
    state.reviews = [];
    updateAuthUI(null, null);
    authGate.classList.remove('hidden');
    appMain.classList.add('hidden');
    const badge = document.getElementById('dbStatusBadge');
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>待 Google 登入</span>`;
    initGoogleIdentityButton();
    lucide.createIcons();
    return;
  }

  // Sync user profile & role from Supabase RPC
  const { data, error } = await sb.rpc('kh_house_sync_profile');
  if (error) {
    console.error('Sync profile error:', error);
    errBox.innerHTML = `<strong>帳號角色同步失敗：</strong>${escapeHtml(error.message)}`;
    errBox.classList.remove('hidden');
    authGate.classList.remove('hidden');
    appMain.classList.add('hidden');
    return;
  }

  const profile = Array.isArray(data) ? data[0] : data;
  if (!profile || profile.is_active === false) {
    await sb.auth.signOut();
    errBox.innerHTML = `<strong>存取已被拒：</strong>您的 Google 帳號（${escapeHtml(user.email)}）已被管理者停用，請聯繫管理者開通權限。`;
    errBox.classList.remove('hidden');
    authGate.classList.remove('hidden');
    appMain.classList.add('hidden');
    return;
  }

  state.profile = profile;
  state.role = profile.role || 'user';
  updateAuthUI(user, profile);

  // Pre-fill member name in review form
  const memberInput = document.getElementById('reviewMemberName');
  if (memberInput && !memberInput.value) {
    memberInput.value = profile.display_name || user.email.split('@')[0];
  }

  authGate.classList.add('hidden');
  appMain.classList.remove('hidden');
  await fetchAllData();
  await syncCloudGeminiStatus();
  if (isAdmin()) {
    await fetchAdminUsers();
  }
}

async function syncCloudGeminiStatus() {
  const tag = document.getElementById('geminiModeTag');
  const adminBox = document.getElementById('adminGeminiKeyBox');
  if (adminBox) {
    adminBox.classList.toggle('hidden', !isAdmin());
  }

  try {
    const { data, error } = await sb.rpc('kh_house_get_gemini_status');
    if (error) throw error;
    let configured = Boolean(data?.configured);

    // If Admin already pasted a key into localStorage previously, auto-migrate it securely to server-side vault
    const legacyLocalKey = localStorage.getItem('KH_HOUSE_GEMINI_KEY');
    if (isAdmin() && !configured && legacyLocalKey && legacyLocalKey.trim().length > 15) {
      const saveRes = await sb.rpc('kh_house_set_gemini_key', { p_api_key: legacyLocalKey.trim() });
      if (!saveRes.error && saveRes.data?.configured) {
        configured = true;
        localStorage.removeItem('KH_HOUSE_GEMINI_KEY');
        showToast('已自動將您的 Gemini API Key 移轉至雲端伺服器，全體家庭成員現已共享！');
      }
    }

    state.cloudGeminiConfigured = configured;
    if (tag) {
      if (configured) {
        tag.textContent = '雲端共享 Gemini AI 已啟用';
        tag.className = 'text-[10px] font-bold px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-300';
      } else {
        tag.textContent = '內建量化引擎';
        tag.className = 'text-[10px] font-bold px-2 py-0.5 bg-[#F0F4FF] text-[#2251FF] border border-[#2251FF]/20';
      }
    }
  } catch (err) {
    console.error('Gemini status check error:', err);
  }
}

function updateAuthUI(user, profile) {
  const label = document.getElementById('authBtnLabel');
  const btn = document.getElementById('btnAuthAction');
  const avatar = document.getElementById('userAvatar');
  const iconDef = document.getElementById('userIconDefault');
  const roleBadge = document.getElementById('roleBadge');
  const addBtn = document.getElementById('btnOpenAddModal');
  const adminTabBtn = document.getElementById('tabBtnAdmin');

  if (user && profile) {
    const shortName = profile.display_name || (user.email ? user.email.split('@')[0] : '已登入');
    label.textContent = `${shortName}・登出`;
    btn.className = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs sm:text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition cursor-pointer';

    if (profile.avatar_url) {
      avatar.src = profile.avatar_url;
      avatar.classList.remove('hidden');
      iconDef.classList.add('hidden');
    } else {
      avatar.classList.add('hidden');
      iconDef.classList.remove('hidden');
    }

    roleBadge.classList.remove('hidden');
    roleBadge.classList.add('inline-flex');
    if (profile.role === 'admin') {
      roleBadge.className = 'inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-[#2251FF]/20 text-[#00A9F4] border border-[#00A9F4]/40 rounded-xs';
      roleBadge.textContent = 'ADMIN 管理者';
      addBtn.classList.remove('hidden');
      adminTabBtn.classList.remove('hidden');
    } else {
      roleBadge.className = 'inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-white/10 text-slate-200 border border-white/20 rounded-xs';
      roleBadge.textContent = 'USER 使用者';
      addBtn.classList.add('hidden');
      adminTabBtn.classList.add('hidden');
    }
  } else {
    label.textContent = 'Google 登入';
    btn.className = 'inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold bg-[#2251FF] hover:bg-[#1639C6] text-white rounded-xs transition cursor-pointer';
    avatar.classList.add('hidden');
    iconDef.classList.remove('hidden');
    roleBadge.classList.add('hidden');
    roleBadge.classList.remove('inline-flex');
    addBtn.classList.add('hidden');
    adminTabBtn.classList.add('hidden');
  }
}

// =========================================================================
// Render Functions
// =========================================================================

function renderAll() {
  const filtered = getFilteredListings();
  renderKPIs(filtered);
  renderListingsGrid(filtered);
  renderPkBadge();
  if (state.activeTab === 'map') renderMap(filtered);
  if (state.activeTab === 'compare') renderCompareSection();
  lucide.createIcons();
}

function renderKPIs(filtered) {
  document.getElementById('kpiCount').textContent = filtered.length;
  const r11 = filtered.filter(x => x.mrt_station === 'R11 高雄車站').length;
  const r12 = filtered.filter(x => x.mrt_station === 'R12 後驛').length;
  const r13 = filtered.filter(x => x.mrt_station === 'R13 凹子底').length;
  document.getElementById('kpiStationBreakdown').textContent = `R11(${r11}) ・ R12(${r12}) ・ R13(${r13})`;

  const favs = filtered.filter(x => x.status === '列為首選').length;
  document.getElementById('kpiFavorites').textContent = favs;

  if (filtered.length > 0) {
    const avgP = Math.round(filtered.reduce((s, x) => s + x.total_price_wan, 0) / filtered.length);
    const unitItems = filtered.filter(x => x.unit_price_wan);
    const avgU = unitItems.length
      ? (unitItems.reduce((s, x) => s + Number(x.unit_price_wan), 0) / unitItems.length).toFixed(1)
      : '-';
    const avgW = (filtered.reduce((s, x) => s + x.walk_minutes, 0) / filtered.length).toFixed(1);

    document.getElementById('kpiAvgPrice').textContent = avgP.toLocaleString();
    document.getElementById('kpiAvgUnit').textContent = `平均單價 ${avgU} 萬/坪`;
    document.getElementById('kpiAvgWalk').textContent = avgW;
  } else {
    document.getElementById('kpiAvgPrice').textContent = '-';
    document.getElementById('kpiAvgUnit').textContent = '平均單價 - 萬/坪';
    document.getElementById('kpiAvgWalk').textContent = '-';
  }
}

function getStatusBadgeClass(status) {
  switch (status) {
    case '列為首選': return 'bg-[#051C2C] text-white border-[#051C2C]';
    case '已預約': return 'bg-[#F0F4FF] text-[#2251FF] border-[#2251FF]/40';
    case '已看屋': return 'bg-emerald-50 text-emerald-800 border-emerald-300';
    case '淘汰': return 'bg-slate-100 text-slate-400 border-slate-300';
    default: return 'bg-[#F4F6F9] text-[#051C2C] border-[#D6DFE8]';
  }
}

function renderListingsGrid(filtered) {
  const grid = document.getElementById('listingsGrid');
  const empty = document.getElementById('emptyListings');

  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = filtered.map(item => {
    const aiScore = computeAiScore(item);
    const scores = getListingScores(item);
    const monthly = Math.round(calcMonthlyPayment(item.total_price_wan, 80, 30, 2.3) / 1000) / 10;
    const isPk = state.pkIds.includes(item.id);
    const highlights = (item.highlights || []).slice(0, 3);
    const isFav = item.status === '列為首選';

    return `
      <article class="listing-card bg-white border ${isFav ? 'border-[#2251FF] border-t-4 border-t-[#2251FF]' : 'border-[#D6DFE8] border-t-4 border-t-[#051C2C]'} p-5 flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <!-- Top badges -->
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-2 py-0.5 text-[11px] font-bold bg-[#051C2C] text-white">${escapeHtml(item.mrt_station)}</span>
              <span class="px-2 py-0.5 text-[11px] font-semibold bg-[#F0F4FF] text-[#2251FF] border border-[#2251FF]/20">步行 ${item.walk_minutes} 分</span>
              <span class="px-2 py-0.5 text-[11px] font-semibold bg-[#F4F6F9] text-slate-700 border border-[#D6DFE8]">屋齡 ${item.building_age_years} 年</span>
            </div>
            <div class="px-2 py-0.5 bg-[#F4F6F9] text-[#051C2C] border border-[#D6DFE8] text-[11px] font-bold shrink-0" title="AI 綜合匹配指數">
              AI ${aiScore}
            </div>
          </div>

          <!-- Title & Price -->
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 class="font-serif-mck text-lg font-bold text-[#051C2C] leading-snug">${escapeHtml(item.community_name)}</h3>
              <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(item.address)}</p>
            </div>
            <div class="text-right shrink-0">
              <div class="font-serif-mck text-xl font-bold text-[#051C2C]">${item.total_price_wan.toLocaleString()}<span class="text-xs font-sans font-semibold text-slate-500 ml-0.5">萬</span></div>
              <div class="text-[11px] text-slate-500">${item.unit_price_wan ? `${item.unit_price_wan} 萬/坪` : ''} ・ 月付 ${monthly} 萬</div>
            </div>
          </div>

          <!-- Specs pills -->
          <div class="flex flex-wrap gap-1.5 text-[11px] font-semibold text-[#051C2C]">
            <span class="px-2 py-0.5 bg-[#F4F6F9] border border-[#E6ECF2]">${escapeHtml(item.layout)}</span>
            ${item.total_ping ? `<span class="px-2 py-0.5 bg-[#F4F6F9] border border-[#E6ECF2]">${item.total_ping} 坪</span>` : ''}
            <span class="px-2 py-0.5 bg-[#F4F6F9] border border-[#E6ECF2]">${escapeHtml(item.building_type)}</span>
            ${item.has_flat_parking ? `<span class="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200">坡道平面車位</span>` : `<span class="px-2 py-0.5 bg-slate-100 text-slate-400">無平車</span>`}
          </div>

          <!-- Highlights -->
          <ul class="space-y-1 text-xs text-slate-600 pt-1">
            ${highlights.map(h => `<li class="flex items-start gap-1.5"><span class="text-[#2251FF] font-bold">▪</span><span>${escapeHtml(h)}</span></li>`).join('')}
          </ul>
        </div>

        <!-- Footer actions -->
        <div class="pt-3 border-t border-[#E6ECF2] space-y-2.5">
          <div class="flex items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-1.5">
              <span class="font-bold text-[#051C2C]">評分 ${scores.overall} / 5.0</span>
              <span class="text-slate-400">(${scores.count} 則筆記)</span>
            </div>
            <div class="flex items-center gap-1.5">
              ${isAdmin() ? `
                <select onchange="handleStatusChange('${item.id}', this.value)" class="text-[11px] font-bold px-2 py-1 border ${getStatusBadgeClass(item.status)} cursor-pointer focus:outline-none">
                  ${['待看屋', '已預約', '已看屋', '列為首選', '淘汰'].map(st => `<option value="${st}" ${item.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                </select>
                <button onclick="handleDeleteListing('${item.id}', '${escapeHtml(item.community_name)}')" title="管理者刪除標的" class="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 transition cursor-pointer">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              ` : `
                <span class="text-[11px] font-bold px-2 py-0.5 border ${getStatusBadgeClass(item.status)}">${escapeHtml(item.status)}</span>
              `}
            </div>
          </div>

          <div class="grid grid-cols-4 gap-1.5">
            <a href="${escapeHtml(item.leju_url || 'https://www.leju.com.tw/')}" target="_blank" rel="noopener" class="py-1.5 bg-[#F4F6F9] hover:bg-[#E6ECF2] text-[#051C2C] border border-[#D6DFE8] text-[11px] font-semibold text-center transition">樂居實價</a>
            <a href="${escapeHtml(item.url_591 || 'https://www.591.com.tw/')}" target="_blank" rel="noopener" class="py-1.5 bg-[#F4F6F9] hover:bg-[#E6ECF2] text-[#051C2C] border border-[#D6DFE8] text-[11px] font-semibold text-center transition">591 在售</a>
            <button onclick="openDetailModal('${item.id}')" class="py-1.5 bg-[#051C2C] hover:bg-[#0E2A3F] text-white text-[11px] font-semibold text-center transition cursor-pointer">評分/詳情</button>
            <button onclick="togglePk('${item.id}')" class="py-1.5 border text-[11px] font-semibold text-center transition cursor-pointer ${isPk ? 'bg-[#2251FF] text-white border-[#2251FF]' : 'bg-white hover:bg-[#F0F4FF] text-[#051C2C] border-[#D6DFE8]'}">${isPk ? '✓ 比較中' : '+ 比較'}</button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

async function handleStatusChange(id, newStatus) {
  if (!isAdmin()) {
    showToast('僅管理者可變更物件決策狀態', true);
    renderAll();
    return;
  }
  const { error } = await sb.from('kh_house_listings').update({ status: newStatus, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) {
    showToast('更新狀態失敗：' + error.message, true);
    return;
  }
  const target = state.listings.find(x => x.id === id);
  if (target) target.status = newStatus;
  showToast(`已更新決策狀態為「${newStatus}」並同步雲端`);
  renderAll();
}

async function handleDeleteListing(id, name) {
  if (!isAdmin()) {
    showToast('僅管理者可刪除物件', true);
    return;
  }
  if (!confirm(`確定要從家庭資料庫刪除「${name}」嗎？此操作無法復原。`)) return;
  const { error } = await sb.from('kh_house_listings').delete().eq('id', id);
  if (error) {
    showToast('刪除失敗：' + error.message, true);
    return;
  }
  showToast(`已刪除「${name}」`);
  await fetchAllData();
}

async function handleDeleteReview(reviewId, listingId) {
  if (!confirm('確定要刪除此則評分筆記嗎？')) return;
  const { error } = await sb.from('kh_house_reviews').delete().eq('id', reviewId);
  if (error) {
    showToast('刪除失敗：' + error.message, true);
    return;
  }
  showToast('已刪除該則評分筆記');
  await fetchAllData();
  renderDetailReviews(listingId);
}

// =========================================================================
// Admin User Management Panel
// =========================================================================

async function fetchAdminUsers() {
  if (!isAdmin()) return;
  const { data, error } = await sb.from('kh_house_users').select('*').order('created_at', { ascending: true });
  if (error) {
    showToast('載入成員名單失敗：' + error.message, true);
    return;
  }
  state.adminUsers = data || [];
  renderAdminUsers();
}

function renderAdminUsers() {
  const tbody = document.getElementById('adminUsersTableBody');
  if (!tbody) return;
  if (state.adminUsers.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">尚無成員紀錄</td></tr>`;
    return;
  }
  tbody.innerHTML = state.adminUsers.map(u => {
    const isSelf = state.profile && u.email.toLowerCase() === state.profile.email.toLowerCase();
    const lastLogin = u.last_login_at ? new Date(u.last_login_at).toLocaleString('zh-TW', { hour12: false }) : '尚未登入';
    return `
      <tr class="hover:bg-slate-50">
        <td class="py-3 px-3">
          <div class="flex items-center gap-2.5">
            ${u.avatar_url ? `<img src="${escapeHtml(u.avatar_url)}" class="w-7 h-7 rounded-full object-cover" />` : `<div class="w-7 h-7 rounded-full bg-slate-200 text-slate-600 font-bold flex items-center justify-center">${escapeHtml((u.display_name || u.email)[0].toUpperCase())}</div>`}
            <div>
              <div class="font-bold text-slate-900">${escapeHtml(u.display_name || u.email.split('@')[0])} ${isSelf ? '<span class="text-[10px] text-red-600">(目前帳號)</span>' : ''}</div>
              <div class="text-[11px] text-slate-400">${escapeHtml(u.email)}</div>
            </div>
          </div>
        </td>
        <td class="py-3 px-3">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${u.role === 'admin' ? 'bg-amber-100 text-amber-800' : 'bg-blue-50 text-blue-700'}">
            ${u.role === 'admin' ? '👑 管理者' : '👤 使用者'}
          </span>
        </td>
        <td class="py-3 px-3">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-100 text-red-700'}">
            ${u.is_active ? '啟用中' : '已停用'}
          </span>
        </td>
        <td class="py-3 px-3 text-slate-500">${escapeHtml(lastLogin)}</td>
        <td class="py-3 px-3 text-right space-x-1.5">
          ${isSelf ? '<span class="text-[11px] text-slate-400">主管理者不可停用自己</span>' : `
            <button onclick="adminToggleRole('${escapeHtml(u.email)}', '${u.role === 'admin' ? 'user' : 'admin'}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer">
              設為${u.role === 'admin' ? '使用者' : '管理者'}
            </button>
            <button onclick="adminToggleActive('${escapeHtml(u.email)}', ${!u.is_active})" class="px-2.5 py-1 rounded-lg font-bold cursor-pointer ${u.is_active ? 'bg-red-50 hover:bg-red-100 text-red-700' : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'}">
              ${u.is_active ? '停用帳號' : '重新啟用'}
            </button>
          `}
        </td>
      </tr>
    `;
  }).join('');
}

async function adminToggleRole(email, newRole) {
  if (!isAdmin()) return;
  const { error } = await sb.from('kh_house_users').update({ role: newRole }).eq('email', email);
  if (error) {
    showToast('更新角色失敗：' + error.message, true);
    return;
  }
  showToast(`已將 ${email} 設為 ${newRole === 'admin' ? '管理者' : '一般使用者'}`);
  await fetchAdminUsers();
}

async function adminToggleActive(email, newActive) {
  if (!isAdmin()) return;
  const { error } = await sb.from('kh_house_users').update({ is_active: newActive }).eq('email', email);
  if (error) {
    showToast('更新狀態失敗：' + error.message, true);
    return;
  }
  showToast(newActive ? `已重新啟用 ${email}` : `已停用 ${email} 的存取權限`);
  await fetchAdminUsers();
}

// =========================================================================
// Detail & Family Review Modal
// =========================================================================

function openDetailModal(id) {
  const item = state.listings.find(x => x.id === id);
  if (!item) return;

  document.getElementById('reviewListingId').value = item.id;
  document.getElementById('detailTitle').textContent = item.community_name;
  document.getElementById('detailSubtitle').textContent = `${item.address} ・ 建商：${item.builder || '未填寫'} ・ ${item.floor_info || ''}`;

  document.getElementById('detailBadges').innerHTML = `
    <span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-red-50 text-red-700 border border-red-200">${escapeHtml(item.mrt_station)}</span>
    <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">步行 ${item.walk_minutes} 分鐘</span>
    <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">屋齡 ${item.building_age_years} 年</span>
    <span class="px-2.5 py-0.5 rounded-full text-xs font-bold border ${getStatusBadgeClass(item.status)}">${escapeHtml(item.status)}</span>
  `;

  const monthly = calcMonthlyPayment(item.total_price_wan, 80, 30, 2.3).toLocaleString();
  document.getElementById('detailSpecs').innerHTML = `
    <div><span class="text-slate-400 block">預估總價</span><strong class="text-base text-red-600">${item.total_price_wan.toLocaleString()} 萬</strong></div>
    <div><span class="text-slate-400 block">格局 / 坪數</span><strong class="text-slate-800">${escapeHtml(item.layout)} / ${item.total_ping || '-'} 坪</strong></div>
    <div><span class="text-slate-400 block">車位配置</span><strong class="text-emerald-700">${escapeHtml(item.parking_note || (item.has_flat_parking ? '坡道平面車位' : '無平車'))}</strong></div>
    <div><span class="text-slate-400 block">8成30年月付(2.3%)</span><strong class="text-slate-800">NT$ ${monthly} / 月</strong></div>
  `;

  document.getElementById('detailHighlights').innerHTML = (item.highlights || ['尚無資料']).map(h => `<li>${escapeHtml(h)}</li>`).join('');
  document.getElementById('detailRisks').innerHTML = (item.risks || ['看屋時請確認車位寬度、滲漏水與管委會財務']).map(r => `<li>${escapeHtml(r)}</li>`).join('');

  renderDetailReviews(item.id);
  document.getElementById('detailModal').classList.remove('hidden');
  lucide.createIcons();
}

function renderDetailReviews(listingId) {
  const revs = getListingReviews(listingId);
  const container = document.getElementById('detailReviewsList');
  if (revs.length === 0) {
    container.innerHTML = `<div class="text-xs text-slate-400 bg-slate-50 rounded-xl p-4 text-center">尚無家人評分，歡迎當第一位留下看屋心得的家人！</div>`;
    return;
  }
  container.innerHTML = revs.map(r => {
    const avg = ((r.score_location + r.score_price + r.score_layout + r.score_parking + r.score_living) / 5).toFixed(1);
    const voteCls = r.vote === '推薦首選' ? 'bg-amber-100 text-amber-800' : r.vote === '暫不考慮' ? 'bg-slate-200 text-slate-600' : 'bg-blue-100 text-blue-800';
    const canDelete = isAdmin() || (state.user && r.user_id === state.user.id);
    return `
      <div class="bg-white border border-slate-200 rounded-xl p-3.5 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-xs font-extrabold text-slate-900">${escapeHtml(r.member_name)}</span>
            <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${voteCls}">${escapeHtml(r.vote)}</span>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-xs font-extrabold text-amber-500">★ ${avg}</span>
            ${canDelete ? `<button onclick="handleDeleteReview('${r.id}', '${listingId}')" class="text-[11px] text-slate-400 hover:text-red-600 cursor-pointer">刪除</button>` : ''}
          </div>
        </div>
        <div class="text-[11px] text-slate-400">
          地段 ${r.score_location}★ ・ 價格 ${r.score_price}★ ・ 格局 ${r.score_layout}★ ・ 車位 ${r.score_parking}★ ・ 機能 ${r.score_living}★
        </div>
        ${r.comment ? `<p class="text-xs text-slate-700 leading-relaxed">${escapeHtml(r.comment)}</p>` : ''}
      </div>
    `;
  }).join('');
}

// =========================================================================
// Interactive MRT Map (Google Maps / Taiwan NLSC / OpenStreetMap)
// =========================================================================

function focusMapStation(stationId) {
  if (!state.map) return;
  if (stationId === 'ALL') {
    const bounds = L.latLngBounds(MRT_STATIONS.map(s => [s.lat, s.lng])).pad(0.28);
    state.map.fitBounds(bounds);
    return;
  }
  const st = MRT_STATIONS.find(s => s.id === stationId);
  if (st) {
    state.map.setView([st.lat, st.lng], 16, { animate: true });
  }
}

function renderMap(filtered) {
  if (!state.map) {
    state.map = L.map('mrtMap', { zoomControl: true }).setView([22.6484, 120.3025], 15);

    // 1. Google Maps 街道圖 (繁體中文街道名稱最清晰、免 API Key)
    const googleStreets = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=zh-TW&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps'
    });

    // 2. 內政部國土測繪中心 臺灣通用電子地圖 (台灣官方開放圖磚)
    const nlscTaiwan = L.tileLayer('https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: '&copy; 內政部國土測繪中心 NLSC'
    });

    // 3. OpenStreetMap 標準開放地圖
    const osmStandard = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    });

    // 4. Google 衛星混合圖
    const googleHybrid = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=zh-TW&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Satellite'
    });

    googleStreets.addTo(state.map);

    L.control.layers(
      {
        'Google Maps 街道圖': googleStreets,
        '臺灣通用電子地圖 (國土測繪)': nlscTaiwan,
        'OpenStreetMap 開放地圖': osmStandard,
        'Google 衛星混合圖': googleHybrid
      },
      null,
      { position: 'topright', collapsed: false }
    ).addTo(state.map);

    // Draw MRT Red Line polyline
    const lineCoords = MRT_STATIONS.map(s => [s.lat, s.lng]);
    L.polyline(lineCoords, { color: '#E11D48', weight: 5, opacity: 0.85 }).addTo(state.map);

    // Draw MRT stations + 750m (~10 min walk) radius circles
    MRT_STATIONS.forEach(st => {
      L.circle([st.lat, st.lng], {
        radius: 750,
        color: '#E11D48',
        weight: 1.5,
        dashArray: '6, 6',
        fillColor: '#E11D48',
        fillOpacity: 0.06
      }).addTo(state.map);

      const mrtIcon = L.divIcon({
        className: '',
        html: `<div class="mck-mrt-label"><span class="mck-mrt-dot"></span><span>${st.name}</span></div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      L.marker([st.lat, st.lng], { icon: mrtIcon, zIndexOffset: 500 }).addTo(state.map)
        .bindPopup(`
          <div style="font-family:'Noto Sans TC',sans-serif;min-width:190px;">
            <div style="font-weight:700;font-size:13px;color:#051C2C;">${st.name}</div>
            <div style="font-size:11px;color:#52606D;margin-top:3px;">${st.desc}<br/>虛線紅圈 = 半徑 750 公尺（步行約 10 分鐘）</div>
          </div>
        `);
    });

    state.mapLayerGroup = L.layerGroup().addTo(state.map);
  }

  state.mapLayerGroup.clearLayers();
  filtered.forEach(item => {
    if (!item.lat || !item.lng) return;
    const isFav = item.status === '列為首選';
    const bg = isFav ? '#B45309' : '#2251FF';
    const gmapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.community_name + ' ' + item.address)}`;

    const pin = L.divIcon({
      className: '',
      html: `<div class="mck-house-pin" style="background:${bg};border-color:${bg};">${isFav ? '★ ' : ''}${escapeHtml(item.community_name)} ${item.total_price_wan}萬</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0]
    });
    const marker = L.marker([item.lat, item.lng], { icon: pin, zIndexOffset: isFav ? 400 : 200 });
    marker.bindPopup(`
      <div style="min-width:230px;font-family:'Noto Sans TC',sans-serif;">
        <div style="font-weight:700;font-size:14px;color:#051C2C;">${escapeHtml(item.community_name)}</div>
        <div style="font-size:12px;color:#2251FF;font-weight:700;margin:3px 0;">${item.total_price_wan.toLocaleString()} 萬 ・ ${escapeHtml(item.layout)} ・ 屋齡 ${item.building_age_years} 年</div>
        <div style="font-size:11px;color:#52606D;margin-bottom:8px;">${escapeHtml(item.mrt_station)} 步行 ${item.walk_minutes} 分鐘 ・ ${item.has_flat_parking ? '坡道平面車位' : '無平車'}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
          <a href="${gmapUrl}" target="_blank" style="text-align:center;background:#051C2C;color:#fff;padding:5px 6px;font-size:11px;font-weight:600;text-decoration:none;">Google Maps</a>
          <button onclick="openDetailModal('${item.id}')" style="background:#2251FF;color:#fff;padding:5px 6px;font-size:11px;font-weight:600;border:none;cursor:pointer;">評分/詳情</button>
          <a href="${escapeHtml(item.leju_url || 'https://www.leju.com.tw/')}" target="_blank" style="text-align:center;background:#F4F6F9;color:#051C2C;border:1px solid #D6DFE8;padding:4px 6px;font-size:11px;font-weight:600;text-decoration:none;">樂居實價</a>
          <a href="${escapeHtml(item.url_591 || 'https://www.591.com.tw/')}" target="_blank" style="text-align:center;background:#F4F6F9;color:#051C2C;border:1px solid #D6DFE8;padding:4px 6px;font-size:11px;font-weight:600;text-decoration:none;">591 在售</a>
        </div>
      </div>
    `);
    marker.addTo(state.mapLayerGroup);
  });

  setTimeout(() => {
    state.map.invalidateSize();
  }, 150);
}

// =========================================================================
// PK Comparison & Mortgage Calculator
// =========================================================================

function togglePk(id) {
  const idx = state.pkIds.indexOf(id);
  if (idx >= 0) {
    state.pkIds.splice(idx, 1);
  } else {
    if (state.pkIds.length >= 3) {
      showToast('PK 比較台最多同時勾選 3 間物件，請先取消其中一間', true);
      return;
    }
    state.pkIds.push(id);
  }
  renderAll();
}

function renderPkBadge() {
  document.getElementById('pkCountBadge').textContent = state.pkIds.length;
}

function renderCompareSection() {
  const filtered = getFilteredListings();
  const targets = state.pkIds.length > 0
    ? state.pkIds.map(id => state.listings.find(x => x.id === id)).filter(Boolean)
    : filtered.slice(0, 3);

  const tableBox = document.getElementById('pkTableContainer');
  if (targets.length === 0) {
    tableBox.innerHTML = `<p class="text-xs text-slate-400 py-8 text-center">尚無可比較物件</p>`;
    return;
  }

  const rows = [
    { label: '捷運站 / 步行', fn: x => `${x.mrt_station} (${x.walk_minutes}分)` },
    { label: '預估總價', fn: x => `<span class="text-red-600 font-extrabold">${x.total_price_wan.toLocaleString()} 萬</span>` },
    { label: '參考單價', fn: x => x.unit_price_wan ? `${x.unit_price_wan} 萬/坪` : '-' },
    { label: '8成30年月付', fn: x => `NT$ ${calcMonthlyPayment(x.total_price_wan).toLocaleString()}` },
    { label: '屋齡 / 類型', fn: x => `${x.building_age_years} 年・${x.building_type}` },
    { label: '格局 / 權狀', fn: x => `${x.layout} / ${x.total_ping || '-'} 坪` },
    { label: '平面車位', fn: x => x.has_flat_parking ? '✅ 坡道平面' : '❌ 無' },
    { label: '總戶數', fn: x => x.total_units ? `${x.total_units} 戶` : '-' },
    { label: 'AI 推薦分數', fn: x => `<span class="px-2 py-0.5 rounded bg-slate-900 text-white font-bold">${computeAiScore(x)} 分</span>` },
    { label: '家庭綜合星等', fn: x => `★ ${getListingScores(x).overall}` }
  ];

  tableBox.innerHTML = `
    <table class="w-full text-xs text-left border-collapse">
      <thead>
        <tr class="border-b border-slate-200 bg-slate-50">
          <th class="py-2.5 px-3 font-bold text-slate-500 w-28">比較項目</th>
          ${targets.map(t => `<th class="py-2.5 px-3 font-extrabold text-slate-900">${escapeHtml(t.community_name)}</th>`).join('')}
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100">
        ${rows.map(r => `
          <tr>
            <td class="py-2.5 px-3 font-semibold text-slate-500">${r.label}</td>
            ${targets.map(t => `<td class="py-2.5 px-3 font-medium text-slate-800">${r.fn(t)}</td>`).join('')}
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;

  // Radar Chart (McKinsey Navy, Cobalt Blue, Cyan)
  const ctx = document.getElementById('pkRadarChart').getContext('2d');
  if (state.radarChart) state.radarChart.destroy();
  const palette = [
    { border: '#051C2C', bg: 'rgba(5,28,44,0.16)' },
    { border: '#2251FF', bg: 'rgba(34,81,255,0.16)' },
    { border: '#00A9F4', bg: 'rgba(0,169,244,0.16)' }
  ];
  state.radarChart = new Chart(ctx, {
    type: 'radar',
    data: {
      labels: ['地段捷運', '價格CP值', '格局採光', '車位品質', '生活機能'],
      datasets: targets.map((t, i) => {
        const s = getListingScores(t);
        return {
          label: t.community_name,
          data: [s.location, s.price, s.layout, s.parking, s.living],
          borderColor: palette[i % 3].border,
          backgroundColor: palette[i % 3].bg,
          borderWidth: 2,
          pointRadius: 3
        };
      })
    },
    options: {
      responsive: true,
      scales: {
        r: { min: 0, max: 5, ticks: { stepSize: 1, font: { size: 10 } } }
      },
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 } } } }
    }
  });
}

function updateMortgageCalculator() {
  const price = Number(document.getElementById('calcPrice').value) || 2200;
  const ltv = Number(document.getElementById('calcLtv').value) || 80;
  const years = Number(document.getElementById('calcYears').value) || 30;
  const rate = Number(document.getElementById('calcRate').value) || 2.3;

  const downWan = Math.round(price * (100 - ltv) / 100);
  const loanWan = Math.round(price * ltv / 100);
  const monthly = calcMonthlyPayment(price, ltv, years, rate);
  const income = Math.round(monthly / 0.35);

  document.getElementById('resDownPayment').textContent = `${downWan.toLocaleString()} 萬`;
  document.getElementById('resLoanAmount').textContent = `${loanWan.toLocaleString()} 萬`;
  document.getElementById('resMonthly').textContent = `NT$ ${monthly.toLocaleString()} / 月`;
  document.getElementById('resIncome').textContent = `約 NT$ ${income.toLocaleString()} / 月`;
}

// =========================================================================
// Built-in + Optional Gemini AI Agent Engine
// =========================================================================

function appendChatMessage(role, htmlContent) {
  const box = document.getElementById('chatMessages');
  const wrap = document.createElement('div');
  wrap.className = role === 'user' ? 'flex justify-end' : 'flex justify-start';
  wrap.innerHTML = `
    <div class="${role === 'user' ? 'chat-bubble-user' : 'chat-bubble-ai'} max-w-[88%] px-4 py-3 text-xs sm:text-sm leading-relaxed shadow-xs">
      ${htmlContent}
    </div>
  `;
  box.appendChild(wrap);
  box.scrollTop = box.scrollHeight;
}

function generateLocalAiAnswer(question) {
  const q = question.toLowerCase();
  const filtered = getFilteredListings();
  const sorted = [...filtered].sort((a, b) => computeAiScore(b) - computeAiScore(a));

  // Check if user asks about specific community names
  const mentioned = state.listings.filter(l =>
    q.includes(l.community_name.toLowerCase()) ||
    q.includes(l.community_name.replace(/\s+/g, '').toLowerCase())
  );

  if (mentioned.length >= 2) {
    const [a, b] = mentioned;
    return `
      <strong>🔍 社區雙強深度比較：${escapeHtml(a.community_name)} vs ${escapeHtml(b.community_name)}</strong><br/><br/>
      • <strong>地段與捷運</strong>：${escapeHtml(a.community_name)} 位於 ${escapeHtml(a.mrt_station)}（步行 ${a.walk_minutes} 分）；${escapeHtml(b.community_name)} 位於 ${escapeHtml(b.mrt_station)}（步行 ${b.walk_minutes} 分）。<br/>
      • <strong>價格與月付（8成30年2.3%）</strong>：${escapeHtml(a.community_name)} 約 ${a.total_price_wan} 萬（月付約 ${(calcMonthlyPayment(a.total_price_wan)/10000).toFixed(1)} 萬）；${escapeHtml(b.community_name)} 約 ${b.total_price_wan} 萬（月付約 ${(calcMonthlyPayment(b.total_price_wan)/10000).toFixed(1)} 萬）。<br/>
      • <strong>格局與屋齡</strong>：${escapeHtml(a.community_name)} 為 ${escapeHtml(a.layout)} / 屋齡 ${a.building_age_years} 年；${escapeHtml(b.community_name)} 為 ${escapeHtml(b.layout)} / 屋齡 ${b.building_age_years} 年。<br/>
      • <strong>AI 決策建議</strong>：若重視「${a.total_price_wan < b.total_price_wan ? '預算彈性與空間' : '指標地段與保值性'}」，優先排看 <strong>${escapeHtml(computeAiScore(a) >= computeAiScore(b) ? a.community_name : b.community_name)}</strong>（AI 匹配 ${Math.max(computeAiScore(a), computeAiScore(b))} 分）。建議兩案都加入「PK 比較台」與家人一起投票！
    `;
  }

  if (q.includes('top') || q.includes('推薦') || q.includes('前 3') || q.includes('cp')) {
    const top3 = sorted.slice(0, 3);
    if (top3.length === 0) return '目前篩選條件下沒有符合的物件，建議先放寬總價或步行時間條件。';
    return `
      <strong>🏆 根據您目前的家庭條件（≤${state.maxPrice}萬・≤${state.maxWalk}分・≤${state.maxAge}年・平車），AI 推薦 TOP 3：</strong><br/><br/>
      ${top3.map((x, i) => `
        <strong>${i + 1}. ${escapeHtml(x.community_name)}（${escapeHtml(x.mrt_station)}・AI ${computeAiScore(x)} 分）</strong><br/>
        　總價約 <strong>${x.total_price_wan} 萬</strong>｜${escapeHtml(x.layout)}｜屋齡 ${x.building_age_years} 年｜步行捷運 ${x.walk_minutes} 分鐘<br/>
        　亮點：${escapeHtml((x.highlights || [])[0] || '符合全數硬性條件')}<br/>
      `).join('<br/>')}
      <br/>💡 <strong>策略建議</strong>：若希望「正 3 房＋平車＋留裝潢金」，優先鎖定 <strong>R12 後驛站</strong>；若追求「明星學區與農十六保值性」，可實地評估 <strong>R13 凹子底</strong> 2 房平車是否夠住。
    `;
  }

  if (q.includes('三站') || q.includes('r11') || q.includes('r12') || q.includes('r13') || q.includes('比較')) {
    const c11 = state.listings.filter(x => x.mrt_station === 'R11 高雄車站').length;
    const c12 = state.listings.filter(x => x.mrt_station === 'R12 後驛').length;
    const c13 = state.listings.filter(x => x.mrt_station === 'R13 凹子底').length;
    return `
      <strong>🚇 高雄紅線 R11 ↔ R12 ↔ R13 三站 2,500 萬購屋戰略比較：</strong><br/><br/>
      <strong>1. R12 後驛站（目前收錄 ${c12} 案｜⭐ 2,500 萬甜蜜點）</strong><br/>
      • 單價約 42–49 萬/坪，2,500 萬內最容易買到 <strong>屋齡 1–5 年、正 3 房、平面車位</strong>，且生活機能成熟（高醫、熱河、三民公園），一站到車站、一站到農十六。<br/><br/>
      <strong>2. R13 凹子底站（目前收錄 ${c13} 案｜💎 資產保值王）</strong><br/>
      • 單價約 54–65 萬/坪，受惠富邦漢神三館 BOT 與萬坪森林公園、龍華明星學區。但 2,500 萬內 5 年新大樓多為 <strong>精緻 2 房＋平車</strong>，3 房通常突破 3,000 萬。<br/><br/>
      <strong>3. R11 高雄車站（目前收錄 ${c11} 案｜📈 翻轉潛力區）</strong><br/>
      • 單價約 40–45 萬/坪，預算 2,000–2,300 萬即可入手 42–46 坪正 3 房平車（如日大擁河、翰林苑上水），享五鐵共構紅利，但周邊老舊街廓仍在更新期。
    `;
  }

  if (q.includes('房貸') || q.includes('月付') || q.includes('自備') || q.includes('試算')) {
    const tiers = [1800, 2000, 2200, 2500];
    return `
      <strong>💰 高雄購屋房貸試算（以貸款 8 成、30 年期、利率 2.30% 本息攤還）：</strong><br/><br/>
      ${tiers.map(p => {
        const down = Math.round(p * 0.2);
        const loan = Math.round(p * 0.8);
        const m = calcMonthlyPayment(p, 80, 30, 2.3).toLocaleString();
        return `• 總價 <strong>${p.toLocaleString()} 萬</strong>：自備款 <strong>${down} 萬</strong>｜貸款 ${loan} 萬｜月付約 <strong>NT$ ${m}</strong>`;
      }).join('<br/>')}
      <br/><br/>⚠️ <strong>家庭現金流提醒</strong>：除 20% 頭期款外，建議額外預留 <strong>150–250 萬</strong> 作為代書契稅、仲介費（買方 1–2%）與基礎裝潢家電預備金；因此若總資金抓 2,500 萬，鎖定 <strong>2,100–2,300 萬</strong> 成交帶最從容！
    `;
  }

  if (q.includes('共識') || q.includes('評分') || q.includes('家人')) {
    const revCount = state.reviews.length;
    const favs = state.listings.filter(x => x.status === '列為首選');
    const pending = state.listings.filter(x => x.status === '待看屋');
    return `
      <strong>👨‍👩‍👧‍👦 家庭決策進度與共識彙整：</strong><br/><br/>
      • 雲端物件庫共收錄 <strong>${state.listings.length} 案</strong>，累計 <strong>${revCount} 則</strong>評分筆記。<br/>
      • 目前「⭐ 列為首選」：<strong>${favs.map(x => escapeHtml(x.community_name)).join('、') || '尚未標記'}</strong>。<br/>
      • 尚未預約看屋（待看屋）：共 <strong>${pending.length} 案</strong>。<br/><br/>
      💡 建議每位家人都點擊卡片上的「評分/詳情」，針對「地段、價格、格局、車位、機能」打星，再到「PK 比較台」看五維度雷達圖，就能一眼看出全家人最有共識的冠軍物件！
    `;
  }

  if (q.includes('盡調') || q.includes('清單') || q.includes('注意') || q.includes('必問')) {
    return `
      <strong>🔍 高雄 5 年內電梯大樓＋平面車位・現場看屋盡調必問清單：</strong><br/><br/>
      1. <strong>平面車位實測</strong>：確認權狀為「坡道平面」、車位長寬（是否為 250×550cm 大車位）、是否靠近柱子或管線、管委會是否開放安裝電動車充電樁（EMS）。<br/>
      2. <strong>採光與西曬隔音</strong>：高雄夏季日照強，確認主臥與客廳座向、是否配備 Low-E 玻璃與氣密窗；臨博愛路/九如路/大順路者務必關窗測分貝。<br/>
      3. <strong>公設比與室內實坪</strong>：5 年內新大樓公設比常達 34–36%，務必核算「主建物＋附屬建物」實際可用坪數，避免 2,500 萬買到過小空間。<br/>
      4. <strong>管委會與梯戶比</strong>：查看大廳公告欄之管理費收支餘額、管理費單價（約 70–100 元/坪）以及尖峰時段等電梯秒數。<br/>
      5. <strong>樂居實價比對</strong>：出價前務必點卡片「樂居實價」核對同社區近 6 個月扣除車位後的真實單價。
    `;
  }

  // Default smart summary
  const best = sorted[0];
  return `
    已收到您的提問：「<em>${escapeHtml(question)}</em>」。<br/><br/>
    目前符合條件的共有 <strong>${filtered.length} 個社區</strong>，AI 綜合評分最高為 <strong>${best ? escapeHtml(best.community_name) : '-'}</strong>（${best ? `${best.mrt_station}・步行 ${best.walk_minutes} 分・約 ${best.total_price_wan} 萬` : ''}）。<br/><br/>
    您可以點擊左側的快捷指令（如「推薦 TOP 3」、「比較三站」、「房貸試算」、「盡調清單」），或直接輸入兩個社區名稱讓我幫您 PK，也可以在左側填入 Gemini API Key 開啟自由深度對談模式！
  `;
}

async function askGeminiWithContext(question) {
  const listingsSummary = getFilteredListings().map(x =>
    `- ${x.community_name} (${x.mrt_station}, 步行${x.walk_minutes}分, ${x.total_price_wan}萬, ${x.unit_price_wan || '-'}萬/坪, 屋齡${x.building_age_years}年, ${x.layout}, ${x.total_ping || '-'}坪, 狀態:${x.status})`
  ).join('\n');

  const { data, error } = await sb.rpc('kh_house_ask_gemini', {
    p_question: question,
    p_context: listingsSummary
  });

  if (error) throw new Error(error.message);
  if (!data || !data.ok || !data.answer) {
    throw new Error(data?.error || '雲端 Gemini 代理暫時無回應');
  }
  return escapeHtml(data.answer)
    .replace(/\n/g, '<br/>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
}

async function handleAgentAsk(question) {
  if (!question.trim()) return;
  appendChatMessage('user', escapeHtml(question));

  const box = document.getElementById('chatMessages');
  const loadingWrap = document.createElement('div');
  loadingWrap.className = 'flex justify-start';
  loadingWrap.innerHTML = `<div class="chat-bubble-ai px-4 py-3 text-xs text-slate-500">雲端共享 Gemini AI 正在分析家庭標的庫與市場行情...</div>`;
  if (state.cloudGeminiConfigured) {
    box.appendChild(loadingWrap);
    box.scrollTop = box.scrollHeight;
  }

  let answerHtml = '';
  let loggedServerSide = false;
  if (state.cloudGeminiConfigured) {
    try {
      answerHtml = await askGeminiWithContext(question);
      loggedServerSide = true;
    } catch (err) {
      showToast(err.message + '（已自動切換內建引擎）', true);
      answerHtml = generateLocalAiAnswer(question);
    } finally {
      loadingWrap.remove();
    }
  } else {
    answerHtml = generateLocalAiAnswer(question);
  }

  appendChatMessage('ai', answerHtml);

  // Save log to Supabase if answered by local engine
  if (state.user && !loggedServerSide) {
    const plainAnswer = answerHtml.replace(/<[^>]+>/g, ' ').slice(0, 1500);
    await sb.from('kh_house_ai_logs').insert([{
      user_id: state.user.id,
      member_name: state.profile?.display_name || (state.user.email ? state.user.email.split('@')[0] : '家人'),
      question,
      answer: plainAnswer
    }]);
  }
}

// =========================================================================
// Event Listeners & Initialization
// =========================================================================

function bindEvents() {
  // Station pills
  document.querySelectorAll('.station-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.station-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedStation = btn.dataset.station;
      renderAll();
    });
  });

  // Main tabs
  document.querySelectorAll('.main-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.main-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.tab;
      state.activeTab = target;
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      document.getElementById(`tab-${target}`).classList.remove('hidden');
      if (target === 'map') renderMap(getFilteredListings());
      if (target === 'compare') renderCompareSection();
      if (target === 'admin' && isAdmin()) fetchAdminUsers();
      lucide.createIcons();
    });
  });

  // Filters
  document.getElementById('filterMaxPrice').addEventListener('input', e => {
    state.maxPrice = Number(e.target.value);
    document.getElementById('valMaxPrice').textContent = state.maxPrice.toLocaleString();
    renderAll();
  });
  document.getElementById('filterMaxWalk').addEventListener('input', e => {
    state.maxWalk = Number(e.target.value);
    document.getElementById('valMaxWalk').textContent = state.maxWalk;
    renderAll();
  });
  document.getElementById('filterMaxAge').addEventListener('input', e => {
    state.maxAge = Number(e.target.value);
    document.getElementById('valMaxAge').textContent = state.maxAge;
    renderAll();
  });
  document.getElementById('filterElevatorOnly').addEventListener('change', e => {
    state.elevatorOnly = e.target.checked;
    renderAll();
  });
  document.getElementById('filterFlatParkingOnly').addEventListener('change', e => {
    state.flatParkingOnly = e.target.checked;
    renderAll();
  });
  document.getElementById('filterStatus').addEventListener('change', e => {
    state.statusFilter = e.target.value;
    renderAll();
  });
  document.getElementById('sortBy').addEventListener('change', e => {
    state.sortBy = e.target.value;
    renderAll();
  });
  document.getElementById('filterKeyword').addEventListener('input', e => {
    state.keyword = e.target.value;
    renderAll();
  });

  document.getElementById('btnResetFilters').addEventListener('click', () => {
    state.selectedStation = 'ALL';
    state.maxPrice = 2500;
    state.maxWalk = 10;
    state.maxAge = 5;
    state.elevatorOnly = true;
    state.flatParkingOnly = true;
    state.statusFilter = 'ALL';
    state.keyword = '';
    state.sortBy = 'ai_score';
    document.querySelectorAll('.station-pill').forEach(b => b.classList.toggle('active', b.dataset.station === 'ALL'));
    document.getElementById('filterMaxPrice').value = 2500;
    document.getElementById('valMaxPrice').textContent = '2,500';
    document.getElementById('filterMaxWalk').value = 10;
    document.getElementById('valMaxWalk').textContent = '10';
    document.getElementById('filterMaxAge').value = 5;
    document.getElementById('valMaxAge').textContent = '5';
    document.getElementById('filterElevatorOnly').checked = true;
    document.getElementById('filterFlatParkingOnly').checked = true;
    document.getElementById('filterStatus').value = 'ALL';
    document.getElementById('sortBy').value = 'ai_score';
    document.getElementById('filterKeyword').value = '';
    renderAll();
  });

  // Modals close
  document.querySelectorAll('.modal-close').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.target).classList.add('hidden');
    });
  });

  // Auth buttons (Google OAuth)
  document.getElementById('btnGoogleLoginGate').addEventListener('click', signInWithGoogle);
  document.getElementById('btnAuthAction').addEventListener('click', async () => {
    if (state.user) {
      await sb.auth.signOut();
      showToast('已安全登出 Google 帳號');
    } else {
      await signInWithGoogle();
    }
  });

  // Admin panel controls
  document.getElementById('btnRefreshUsers').addEventListener('click', fetchAdminUsers);
  document.getElementById('addUserForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!isAdmin()) return;
    const email = document.getElementById('newUserEmail').value.trim().toLowerCase();
    const displayName = document.getElementById('newUserName').value.trim() || email.split('@')[0];
    const role = document.getElementById('newUserRole').value;
    const { error } = await sb.from('kh_house_users').upsert([{
      email,
      display_name: displayName,
      role,
      is_active: true
    }], { onConflict: 'email' });
    if (error) {
      showToast('新增/更新成員失敗：' + error.message, true);
      return;
    }
    e.target.reset();
    showToast(`已授權 ${email}（${role === 'admin' ? '管理者' : '一般使用者'}）`);
    await fetchAdminUsers();
  });

  // Open Add Listing Modal (Admin Only)
  document.getElementById('btnOpenAddModal').addEventListener('click', () => {
    if (!isAdmin()) {
      showToast('僅管理者可新增物件', true);
      return;
    }
    document.getElementById('addListingModal').classList.remove('hidden');
  });

  // Submit Add Listing (Admin Only)
  document.getElementById('addListingForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!isAdmin()) {
      showToast('僅管理者可新增物件', true);
      return;
    }
    const fd = new FormData(e.target);
    const station = fd.get('mrt_station');
    const stObj = MRT_STATIONS.find(s => s.id === station) || MRT_STATIONS[1];
    const price = Number(fd.get('total_price_wan'));
    const ping = fd.get('total_ping') ? Number(fd.get('total_ping')) : null;
    const unitPrice = ping ? +(price / ping).toFixed(1) : null;
    const community = fd.get('community_name').trim();
    const hlRaw = (fd.get('highlights') || '').trim();

    const payload = {
      community_name: community,
      mrt_station: station,
      walk_minutes: Number(fd.get('walk_minutes')),
      district: station === 'R13 凹子底' ? '鼓山區' : '三民區',
      address: fd.get('address').trim(),
      total_price_wan: price,
      unit_price_wan: unitPrice,
      building_age_years: Number(fd.get('building_age_years')),
      building_type: '電梯大樓',
      has_flat_parking: fd.get('has_flat_parking') === 'on',
      parking_note: fd.get('parking_note').trim() || '坡道平面車位',
      layout: fd.get('layout').trim(),
      total_ping: ping,
      lat: stObj.lat + (Math.random() - 0.5) * 0.005,
      lng: stObj.lng + (Math.random() - 0.5) * 0.005,
      leju_url: fd.get('leju_url').trim() || `https://www.leju.com.tw/page_search_result?keyword=${encodeURIComponent(community)}`,
      url_591: fd.get('url_591').trim() || `https://sale.591.com.tw/?shType=list&regionid=17&keywords=${encodeURIComponent(community)}`,
      highlights: hlRaw ? hlRaw.split(/[,，]/).map(s => s.trim()).filter(Boolean) : ['家人手動收錄候選物件'],
      risks: ['實地看屋請確認平面車位尺寸與管委會財務'],
      status: '待看屋',
      added_by: state.user.id,
      added_by_name: state.user.email ? state.user.email.split('@')[0] : '家人'
    };

    const { error } = await sb.from('kh_house_listings').insert([payload]);
    if (error) {
      showToast('新增失敗：' + error.message, true);
      return;
    }
    e.target.reset();
    document.getElementById('addListingModal').classList.add('hidden');
    showToast(`已成功新增「${community}」至 Supabase 家庭資料庫！`);
    await fetchAllData();
  });

  // Submit Family Review
  document.getElementById('reviewForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.user) {
      showToast('請先使用 Google 帳號登入', true);
      return;
    }
    const listingId = document.getElementById('reviewListingId').value;
    const payload = {
      listing_id: listingId,
      user_id: state.user.id,
      member_name: document.getElementById('reviewMemberName').value.trim(),
      vote: document.getElementById('reviewVote').value,
      score_location: Number(document.getElementById('sLoc').value),
      score_price: Number(document.getElementById('sPrice').value),
      score_layout: Number(document.getElementById('sLayout').value),
      score_parking: Number(document.getElementById('sPark').value),
      score_living: Number(document.getElementById('sLiving').value),
      comment: document.getElementById('reviewComment').value.trim()
    };

    const { error } = await sb.from('kh_house_reviews').insert([payload]);
    if (error) {
      showToast('評分送出失敗：' + error.message, true);
      return;
    }
    document.getElementById('reviewComment').value = '';
    showToast('已送出家庭評分並同步雲端！');
    await fetchAllData();
    renderDetailReviews(listingId);
  });

  // AI Agent chat
  document.getElementById('chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const input = document.getElementById('chatInput');
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    handleAgentAsk(q);
  });

  document.querySelectorAll('.ai-prompt-btn').forEach(btn => {
    btn.addEventListener('click', () => handleAgentAsk(btn.dataset.prompt));
  });

  document.getElementById('btnSaveGeminiKey').addEventListener('click', async () => {
    if (!isAdmin()) {
      showToast('僅管理者可設定共享 Gemini API Key', true);
      return;
    }
    const input = document.getElementById('geminiApiKeyInput');
    const k = input.value.trim();
    if (k && !k.startsWith('AIza') && !k.startsWith('AQ.')) {
      showToast('格式錯誤：Google AI Studio 的 Gemini API Key 應為 AQ. 或 AIza 開頭', true);
      return;
    }
    const { data, error } = await sb.rpc('kh_house_set_gemini_key', { p_api_key: k });
    if (error) {
      showToast('儲存失敗：' + error.message, true);
      return;
    }
    input.value = '';
    localStorage.removeItem('KH_HOUSE_GEMINI_KEY');
    await syncCloudGeminiStatus();
    if (data?.configured) {
      showToast('已安全存入 Supabase 伺服器！全體家庭成員皆可直接共享您的 Gemini AI');
    } else {
      showToast('已清除雲端金鑰並切換回內建引擎');
    }
  });

  document.getElementById('btnLoadAiLogs').addEventListener('click', async () => {
    const { data, error } = await sb.from('kh_house_ai_logs').select('*').order('created_at', { ascending: false }).limit(5);
    if (error || !data || data.length === 0) {
      showToast('雲端尚無歷史提問紀錄');
      return;
    }
    data.reverse().forEach(log => {
      appendChatMessage('user', `[${escapeHtml(log.member_name)}] ${escapeHtml(log.question)}`);
      appendChatMessage('ai', escapeHtml(log.answer));
    });
    showToast(`已載入最近 ${data.length} 筆家人歷史分析`);
  });

  // PK clear & Mortgage inputs
  document.getElementById('btnClearPk').addEventListener('click', () => {
    state.pkIds = [];
    renderAll();
  });
  ['calcPrice', 'calcLtv', 'calcYears', 'calcRate'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateMortgageCalculator);
  });
}

// Boot
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  bindEvents();
  updateMortgageCalculator();

  appendChatMessage('ai', `
    👋 您好！我是您家的 <strong>高雄紅線找房 AI Agent</strong>。<br/>
    我已鎖定您的核心購屋條件：<strong>紅線 R11 高雄車站 ↔ R13 凹子底、步行 ≤ 10 分鐘、總價 ≤ 2,500 萬、屋齡 ≤ 5 年、電梯大樓、必備汽車平面車位</strong>，並已連線 Supabase 家庭物件庫！<br/><br/>
    請直接點擊左側快捷按鈕，或輸入想比較的社區名稱（例如：「<em>聯茂知裏和遠雄 PARK 16 怎麼選？</em>」）。
  `);

  await initAuth();
});
