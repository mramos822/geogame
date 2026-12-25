// ============================================================================
// social/social-panel.js — loading-screen Social panel: friends list and their
// status, Friends/Requests tabs, a friend's profile, relationship buttons (fav /
// add / accept / remove / block), Blocked and Sent boards, search/sort, Add
// Friend panel, request banner notification.
// Loads after i18n-data.js (registers via onLangChange).
//
// Classic <script>s sharing one global scope, loaded in order in play/index.html.
// ============================================================================

document.getElementById('loading-social-back-wrap')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap = document.getElementById('loading-social-back-wrap');
  wrap.classList.add('confirm-pressed');
  setTimeout(() => wrap.classList.remove('confirm-pressed'), 50);
  document.getElementById('loading-social-group')?.classList.add('table-gone');
  document.getElementById('loading-screen').classList.remove('table-shown');
  _updateSocialBadge();
});

// ── Social panel friends list ───────────────────────────────────────────────

let socialActiveTab = 'friends';
let socialSort = localStorage.getItem('socialSort') || 'conn';

// Social data cache loaded from Supabase
let socialData = { friends: [], requests: [], sent: [], blocked: [], blockedMe: [] };

// Local backup (see loadSocialData): if the server request fails, use the last
// value stored here instead of leaving the friends panel empty.
function _loadCachedSocialData() {
  try { return JSON.parse(localStorage.getItem('cachedSocialData') || 'null'); } catch (e) { return null; }
}

// Favorites persisted in localStorage by user ID
function getSocialFavs() {
  try { return new Set(JSON.parse(localStorage.getItem('socialFavs') || '[]')); } catch { return new Set(); }
}
function saveSocialFavs(set) { localStorage.setItem('socialFavs', JSON.stringify([...set])); }

// The friend whose profile is open
let currentFriendProfile = null;

function relStatus(f) {
  if (!f) return 'none';
  const id = f.id;
  if (socialData.blocked.some(b => b.id === id))  return 'blocked';
  if (socialData.friends.some(x => x.id === id))  return 'friend';
  if (socialData.requests.some(r => r.id === id)) return 'request';
  if (socialData.sent.some(s => s.id === id))     return 'sent';
  return 'none';
}

function getStatusObj(f) {
  if (!f || !f.last_active) return { cls: 'offline', minsAgo: 9999 };
  const secsAgo = (Date.now() - new Date(f.last_active)) / 1000;
  if (secsAgo > 120) return { cls: 'offline', minsAgo: secsAgo / 60 };
  if (f.is_playing) return { cls: 'playing', minsAgo: 0 };
  return { cls: 'online', minsAgo: 0 };
}

function socialStatusText(f) {
  if (!f || !f.last_active) return t('social.offline') || 'Sin conexión';
  const secsAgo  = (Date.now() - new Date(f.last_active)) / 1000;
  const minsAgo  = secsAgo / 60;
  const hoursAgo = minsAgo / 60;
  const daysAgo  = hoursAgo / 24;
  const monthsAgo = daysAgo / 30.5;
  const yearsAgo  = daysAgo / 365;
  // is_playing uses the same 120s window as getStatusObj (not the 20s "online"
  // one below) — without this, a player idle a bit mid-game (nothing for
  // 20-120s) still had the cell blinking green (getStatusObj still classes them
  // "playing") but the text already changed to "1 minute ago" instead of
  // "Playing", despite still really playing.
  if (f.is_playing && secsAgo <= 120) return t('social.playing') || 'Jugando';
  if (secsAgo <= 20) return t('social.online') || 'En línea';
  let n, unit;
  if (yearsAgo >= 1)       { n = Math.round(yearsAgo);  unit = t(n === 1 ? 'social.unitYear'  : 'social.unitYears');  }
  else if (monthsAgo >= 1) { n = Math.round(monthsAgo); unit = t(n === 1 ? 'social.unitMonth' : 'social.unitMonths'); }
  else if (daysAgo >= 1)   { n = Math.round(daysAgo);   unit = t(n === 1 ? 'social.unitDay'   : 'social.unitDays');   }
  else if (hoursAgo >= 1)  { n = Math.round(hoursAgo);  unit = t(n === 1 ? 'social.unitHour'  : 'social.unitHours');  }
  else                     { n = Math.max(1, Math.round(minsAgo)); unit = t(n === 1 ? 'social.unitMin' : 'social.unitMins'); }
  return t('social.ago', { n, unit });
}

function updateSocialTabCounts() {
  const friendsTab  = document.getElementById('loading-social-tab-friends');
  const requestsTab = document.getElementById('loading-social-tab-requests');
  if (friendsTab)  friendsTab.textContent = `${t('social.tab.friends')} (${socialData.friends.length})`;
  if (requestsTab) requestsTab.textContent = `${t('social.tab.requests')} (${socialData.requests.length})`;
  _updateSocialBadge();
}

function _updateSocialBadge() {
  const badge = document.getElementById('social-notif-badge');
  if (!badge) return;
  const panelOpen = !document.getElementById('loading-social-group')?.classList.contains('table-gone');
  const hasRequests = socialData.requests.length > 0;
  if (hasRequests && !panelOpen) {
    if (badge.style.display === 'none') {
      badge.style.display = 'flex';
      // re-trigger animation on each new appearance
      badge.style.animation = 'none';
      void badge.offsetWidth;
      badge.style.animation = '';
    }
  } else {
    badge.style.display = 'none';
  }

  // Detect new requests and show the banner notification (only if panel closed)
  const currentIds = new Set(socialData.requests.map(r => r.friendshipId));
  if (_knownRequestIds !== null && panelOpen === false) {
    const newReqs = socialData.requests.filter(r => !_knownRequestIds.has(r.friendshipId));
    if (newReqs.length > 0) {
      _showFriendRequestNotif(newReqs[newReqs.length - 1]);
    }
  }
  _knownRequestIds = currentIds;
}

const _FREQ_NOTIF_MS = 10000;
let _freqNotifTimer   = null;
let _freqNotifReqId   = null;
let _freqNotifAcceptCb = null;
let _freqNotifDeclineCb = null;

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('friend-req-notif-accept')?.addEventListener('click', () => {
    if (typeof sfxCheck !== 'undefined') { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); }
    const cb = _freqNotifAcceptCb;
    _dismissFriendRequestNotif();
    if (cb) cb();
  });
  document.getElementById('friend-req-notif-decline')?.addEventListener('click', () => {
    if (typeof sfxCheck !== 'undefined') { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); }
    const cb = _freqNotifDeclineCb;
    _dismissFriendRequestNotif();
    if (cb) cb();
  });
});

function _showFriendRequestNotif(req) {
  const banner = document.getElementById('friend-req-notif');
  const bar    = document.getElementById('friend-req-notif-bar');
  const nameEl = document.getElementById('friend-req-notif-name');
  const subEl  = document.getElementById('friend-req-notif-sub');
  if (!banner) return;

  _freqNotifReqId = req.friendshipId;

  const capturedFriendshipId = req.friendshipId;
  _freqNotifAcceptCb = async () => {
    try {
      await window.sbAcceptRequest(capturedFriendshipId);
      loadSocialData(false);
    } catch (e) { console.warn('[friendReqNotif] accept error:', e); }
  };
  _freqNotifDeclineCb = async () => {
    try {
      await window.sbDeleteFriendship(capturedFriendshipId);
      loadSocialData(false);
    } catch (e) { console.warn('[friendReqNotif] decline error:', e); }
  };

  if (nameEl) nameEl.textContent = req.name || '?';
  if (subEl)  subEl.textContent  = typeof t === 'function'
    ? t('social.sentYouRequest', 'te envió una solicitud de amistad')
    : 'te envió una solicitud de amistad';

  banner.style.display = 'block';
  if (typeof sfxCheck !== 'undefined') { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); }

  if (bar) {
    bar.style.transition = 'none';
    bar.style.width = '100%';
    void bar.offsetWidth;
    bar.style.transition = 'width ' + _FREQ_NOTIF_MS + 'ms linear';
    bar.style.width = '0%';
  }

  clearTimeout(_freqNotifTimer);
  _freqNotifTimer = setTimeout(() => { _dismissFriendRequestNotif(); }, _FREQ_NOTIF_MS);
}

function _dismissFriendRequestNotif() {
  const banner = document.getElementById('friend-req-notif');
  if (banner) {
    banner.classList.add('leaving');
    setTimeout(() => { banner.style.display = 'none'; banner.classList.remove('leaving'); }, 300);
  }
  clearTimeout(_freqNotifTimer);
  _freqNotifReqId    = null;
  _freqNotifAcceptCb = null;
  _freqNotifDeclineCb = null;
}

// Load all social data from Supabase and re-render.
async function loadSocialData(showLoader = true) {
  if (!window._accountLoggedIn || !window._sbUserId) {
    socialData = { friends: [], requests: [], sent: [], blocked: [], blockedMe: [] };
    _knownRequestIds = null;
    renderSocial(); updateSocialTabCounts(); return;
  }
  if (showLoader) {
    const list = document.getElementById('loading-social-list');
    if (list) list.innerHTML = `<div class="loading-social-empty">${t('social.loadingUsers')}</div>`;
  }
  try {
    const _social = typeof window.withConnCheck === 'function'
      ? await window.withConnCheck(window.sbLoadSocialData(window._sbUserId), 6000)
      : await window.sbLoadSocialData(window._sbUserId);
    if (!_social) {
      // Offline (error bubble already shown): fall back to the last locally
      // stored data instead of leaving the panel empty.
      const cached = _loadCachedSocialData();
      if (cached) socialData = cached;
      renderSocial(); updateSocialTabCounts(); return;
    }
    socialData = _social;
    try { localStorage.setItem('cachedSocialData', JSON.stringify(socialData)); } catch (e) {}
    if (typeof window.Friends !== 'undefined') {
      // Keep id/last_active/is_playing: the invite panels use getFriends() and
      // need live status (online/playing), like the social panel.
      // NOTE: must ALSO carry frameCode/cardCode/cellCode/panelCode and the gq_*
      // fields — otherwise this _setCache (which runs on every loadSocialData,
      // fairly often via the poll) overwrites the fuller cache built by
      // loadFriends() in friends.js and leaves them undefined. Without this, the
      // in-game GlobeQuiz friends bar (buildGqFriendRows) never found any friend
      // with today's streak even when they had one on the server.
      window.Friends._setCache(socialData.friends.map(f => ({
        id: f.id, name: f.name, score: f.score, avatar: f.avatar || '',
        last_active: f.last_active || null, is_playing: f.is_playing || false,
        is_practicing: f.is_practicing || false,
        frameCode: f.frameCode || '0001', cardCode: f.cardCode || '0001',
        cellCode: f.cellCode || '0001', panelCode: f.panelCode || '0001',
        gqStreakCount: f.gqStreakCount || 0,
        gqStreakLastDate: f.gqStreakLastDate || null,
        gqTodayTimeMs: (typeof f.gqTodayTimeMs === 'number') ? f.gqTodayTimeMs : null,
      })));
    }
  } catch (e) {
    console.warn('[social] error loading:', e.message);
  }
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
  updateSocialTabCounts();
  if (!document.getElementById('loading-blocked-group')?.classList.contains('table-gone')) renderBlockedList();
  if (!document.getElementById('loading-sent-group')?.classList.contains('table-gone'))    renderSentList();
  _subscribeFriendStatuses(socialData.friends.map(f => f.id));
  _startSocialListPoll();
  // If the friend detail panel is open, sync friendshipId and buttons
  if (currentFriendProfile) {
    const all = [...socialData.friends, ...socialData.requests, ...socialData.sent, ...socialData.blocked];
    const fresh = all.find(x => x.id === currentFriendProfile.id);
    if (fresh) currentFriendProfile.friendshipId = fresh.friendshipId;
    if (typeof updateFriendButtons === 'function') updateFriendButtons();
  }
  window._socialDataFetched = true;
}

// Render the active tab.
function renderSocial(filter = '') {
  if (socialActiveTab === 'requests') renderSocialRequests(filter);
  else renderSocialFriends(filter);
}

function renderSocialRequests(filter = '') {
  const list = document.getElementById('loading-social-list');
  if (!list) return;
  updateSocialTabCounts();
  const reqs = socialData.requests.filter(f => f.name.toLowerCase().includes(filter.toLowerCase()));
  list.innerHTML = '';
  if (reqs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading-social-empty';
    empty.textContent = t('social.noData');
    list.appendChild(empty);
    return;
  }
  reqs.forEach((f) => {
    const row = document.createElement('div');
    row.className = 'loading-social-row loading-social-request' + (window.CUSTOMIZE_CELL_LIGHT_TEXT?.has(f.cellCode) ? ' cell-light-text' : '');
    row.dataset.friendId = f.id;
    row.style.setProperty('--cust-cell', `url('${window.CustomizeAssets.cellUrl(f.cellCode)}')`);
    row.innerHTML =
      window._socialAvatarHtml(f.avatar, f.frameCode) +
      `<div class="loading-social-info">` +
        `<span class="loading-social-name">${escHtml(f.name)}</span>` +
        `<span class="loading-social-status">${t('social.sentYouRequest')}</span>` +
      `</div>` +
      `<div class="loading-social-req-actions">` +
        `<button class="loading-social-req-btn accept" type="button" aria-label="Aceptar">✓</button>` +
        `<button class="loading-social-req-btn reject" type="button" aria-label="Rechazar">✕</button>` +
      `</div>`;
    row.querySelector('.accept').addEventListener('click', (e) => { e.stopPropagation(); respondRequest(f, true); });
    row.querySelector('.reject').addEventListener('click', (e) => { e.stopPropagation(); respondRequest(f, false); });
    row.addEventListener('click', () => openFriendProfile(f));
    list.appendChild(row);
  });
}

function respondRequest(friend, accepted) {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const op = accepted
    ? window.sbAcceptRequest(friend.friendshipId)
    : window.sbDeleteFriendship(friend.friendshipId);
  op.then(() => loadSocialData(false)).catch(e => console.warn('[social] respondRequest:', e));
}

// Click on a "Playing" friend's eye: finds their active versus match and, if a
// supported mode, opens the spectator panel. The RLS policy
// "matches_select_friends" is what really decides if I can read that row — if
// we're not accepted friends, the select returns nothing.
// No versus game (short rounds with their own timer) should stay "active"
// longer than this — if the normal close (game end / player abandon) never
// marked it (tab closed abruptly, crash, network drop), it stayed "active" in
// the DB FOREVER. Since openSpectatorForFriend() always checks this BEFORE
// going to the solo-game spectator, such a stale row permanently blocked
// spectating that person in solo mode — it hung trying to open a phantom
// versus game nobody is playing.
const STALE_MATCH_MS = 20 * 60 * 1000; // 20 minutes

async function openSpectatorForFriend(f) {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  try {
    const { data, error } = await window.sb
      .from('matches')
      .select('id, mode, status, created_at')
      .or(`host_id.eq.${f.id},guest_id.eq.${f.id}`)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const isStale = data && (Date.now() - new Date(data.created_at).getTime()) > STALE_MATCH_MS;
    if (data && isStale) {
      // Self-cleanup: the first person to hit this fixes it permanently (no
      // manual DB fix needed each time) — response not awaited, must not delay
      // the spectate attempt.
      window.sb.from('matches').update({ status: 'abandoned' }).eq('id', data.id).then(() => {}, () => {});
    }
    if (data && !isStale) {
      // In a VERSUS game — all 4 modes now have real spectator UI (REAL_UI_MODES
      // covers them all since Monuments was integrated), so no need to filter by
      // mode here.
      if (typeof window.openSpectator === 'function') window.openSpectator(data.id, f);
      return;
    }
    // No active 1v1 match — are they in a GROUP duel (lobby of up to 10)?
    // Needs the "lobby_members_select_friends"/"lobbies_select_friends" policy
    // (see supabase/group_spectator_mode.sql) to read it from outside.
    const { data: lobbyRows } = await window.sb
      .from('lobby_members')
      .select('lobby_id, l:lobby_id(id, status, created_at)')
      .eq('user_id', f.id)
      .limit(5);
    const activeLobby = (lobbyRows || []).map(r => r.l).find(l => l && l.status === 'active');
    if (activeLobby) {
      if (typeof window.openSpectatorGroup === 'function') window.openSpectatorGroup(activeLobby.id, f);
      return;
    }
    // No group duel either but "Playing" → assume a solo game (Gira
    // Mundial/solo mode) and join their 'solo-{id}' channel directly.
    if (typeof window.openSpectatorSolo === 'function') window.openSpectatorSolo(f.id, f);
  } catch (e) {
    window.showGlobalToast('No se pudo abrir la partida.');
  }
}

function renderSocialFriends(filter = '') {
  const list = document.getElementById('loading-social-list');
  if (!list) return;
  updateSocialTabCounts();
  const favs = getSocialFavs();
  const sortFns = {
    conn:        (a, b) => getStatusObj(a.f).minsAgo - getStatusObj(b.f).minsAgo,
    'score-desc':(a, b) => b.f.score - a.f.score,
    'score-asc': (a, b) => a.f.score - b.f.score,
    'name-asc':  (a, b) => a.f.name.localeCompare(b.f.name),
    'name-desc': (a, b) => b.f.name.localeCompare(a.f.name),
  };
  const baseSort = sortFns[socialSort] || sortFns.conn;
  const friends = socialData.friends
    .filter(f => f.name.toLowerCase().includes(filter.toLowerCase()))
    .filter(f => !socialData.blocked.some(b => b.id === f.id))
    .map(f => ({ f }))
    .sort((a, b) => {
      const fa = favs.has(a.f.id) ? 0 : 1;
      const fb = favs.has(b.f.id) ? 0 : 1;
      return (fa - fb) || baseSort(a, b);
    });
  list.innerHTML = '';
  if (friends.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading-social-empty';
    empty.textContent = t('social.noData');
    list.appendChild(empty);
    return;
  }
  friends.forEach(({ f }) => {
    const fav = favs.has(f.id);
    const st = getStatusObj(f);
    const row = document.createElement('div');
    row.className = 'loading-social-row status-' + st.cls + (fav ? ' is-fav' : '') + (window.CUSTOMIZE_CELL_LIGHT_TEXT?.has(f.cellCode) ? ' cell-light-text' : '');
    row.dataset.friendId = f.id;
    window.CustomizeAssets.applyCellForStatus(row, f.cellCode, st.cls);
    row.innerHTML =
      window._socialAvatarHtml(f.avatar, f.frameCode) +
      `<div class="loading-social-info">` +
        `<div class="loading-social-name-row">` +
          `<span class="loading-social-name">${fav ? '★ ' : ''}${escHtml(f.name)}</span>` +
        `</div>` +
        `<span class="loading-social-status"><span class="dot ${st.cls}"></span>${socialStatusText(f)}</span>` +
      `</div>` +
      `<div class="loading-social-score">` +
        (st.cls === 'playing' && (!f.is_practicing || window._sbUserId === window.DEV_UID) ? `<img class="social-spectate-eye" src="images/spectate.png" alt="" draggable="false" oncontextmenu="return false" title="Ver partida">` : '') +
        `<img class="loading-social-points" src="images/points.png" alt="" draggable="false" oncontextmenu="return false">` +
        `<span class="loading-social-score-val">${f.score.toLocaleString()}</span>` +
      `</div>` +
      `<span class="loading-social-rankname">${(typeof getRank === 'function' ? getRank(f.score).name : '')}</span>` +
      `<img class="loading-social-emote" src="${(typeof getRank === 'function' ? getRank(f.score).img : 'images/ranks/1.png')}" alt="" draggable="false" oncontextmenu="return false">`;
    row.addEventListener('click', () => openFriendProfile(f));
    const eyeBtn = row.querySelector('.social-spectate-eye');
    if (eyeBtn) {
      eyeBtn.addEventListener('click', (e) => { e.stopPropagation(); openSpectatorForFriend(f); });
    }
    list.appendChild(row);
  });

  // Blocked users at the bottom
  socialData.blocked
    .filter(b => b.name.toLowerCase().includes(filter.toLowerCase()))
    .forEach((b) => {
      const row = document.createElement('div');
      row.className = 'loading-social-row status-offline is-blocked-row';
      row.innerHTML =
        window._socialAvatarHtml(b.avatar, b.frameCode) +
        `<div class="loading-social-info">` +
          `<span class="loading-social-name">${escHtml(b.name)}</span>` +
          `<span class="loading-social-status">${t('social.blockedStatus')}</span>` +
        `</div>` +
        `<div class="loading-social-score">` +
          `<img class="loading-social-points" src="images/points.png" alt="" draggable="false" oncontextmenu="return false">` +
          `<span class="loading-social-score-val">${b.score.toLocaleString()}</span>` +
        `</div>` +
        `<span class="loading-social-rankname">${(typeof getRank === 'function' ? getRank(b.score).name : '')}</span>` +
        `<img class="loading-social-emote" src="${(typeof getRank === 'function' ? getRank(b.score).img : 'images/ranks/1.png')}" alt="" draggable="false" oncontextmenu="return false">`;
      row.addEventListener('click', () => openFriendProfile(b));
      list.appendChild(row);
    });
}

let _friendStatusInterval = null;

function _applyFriendPanelStatus(f) {
  const fg = document.getElementById('loading-friend-group');
  if (!fg || fg.classList.contains('table-gone')) return;
  const isOffline = getStatusObj(f).cls === 'offline';
  fg.classList.toggle('is-offline', isOffline);
  const statusEl = document.getElementById('loading-friend-status');
  if (statusEl && relStatus(f) === 'friend') {
    statusEl.textContent = socialStatusText(f);
    statusEl.className = 'loading-friend-status ' + getStatusObj(f).cls;
  }
}

function _startFriendStatusPoll(friendId) {
  clearInterval(_friendStatusInterval);
  _friendStatusInterval = setInterval(async () => {
    const fg = document.getElementById('loading-friend-group');
    if (!fg || fg.classList.contains('table-gone')) { clearInterval(_friendStatusInterval); return; }
    try {
      const { data } = await window.sb.from('profiles')
        .select('last_active,is_playing').eq('id', friendId).single();
      if (!data || !currentFriendProfile) return;
      currentFriendProfile.last_active = data.last_active;
      currentFriendProfile.is_playing  = data.is_playing;
      _applyFriendPanelStatus(currentFriendProfile);
    } catch(e) {}
  }, 10000);
}

// Open a friend's profile with real Supabase data.
// #loading-friend-group (220) normally sits BELOW #loading-versus-group
// (225) on purpose — see that panel's own z-index comment: it must win when
// you JOIN a group while a friend profile happens to already be open behind
// it. But clicking a member row INSIDE the group panel (see _buildMemberRow
// in lobby.js) also opens this same friend panel — with the default order
// it opened UNDERNEATH the still-visible group panel, invisible (the
// reported "el panel de perfil de mi amigo... se pone atrás"). Bumped above
// it ONLY for that case (group panel actually open right now), so the
// earlier "join while already open" fix is untouched.
function _raiseFriendPanelIfOverGroup(friendGroup) {
  if (!friendGroup) return;
  const versusGroup = document.getElementById('loading-versus-group');
  const groupOpen = !!versusGroup && versusGroup.classList.contains('panel-visible') && !versusGroup.classList.contains('table-gone');
  friendGroup.classList.toggle('above-versus-group', groupOpen);
}
function openFriendProfile(friend) {
  if (socialData.blockedMe.some(b => b.id === friend.id)) {
    sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
    currentFriendProfile = friend;
    _clearFriendPanel();
    const friendGroup = document.getElementById('loading-friend-group');
    if (friendGroup) friendGroup.classList.remove('table-gone');
    _raiseFriendPanelIfOverGroup(friendGroup);
    _showFriendPanelError(true);
    return;
  }
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  currentFriendProfile = friend;
  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

  // If this record came without presence data (e.g. opened from Rankings, or a
  // stale cache), pull it from the friends cache first and always do an
  // immediate one-shot fetch so the status isn't stuck on "Sin conexión" until
  // the 10s poll.
  if (friend && friend.id && friend.last_active == null) {
    const cached = ((typeof getFriends === 'function' ? getFriends() : []) || [])
      .find(x => x.id === friend.id) || socialData.friends.find(x => x.id === friend.id);
    if (cached && cached.last_active) {
      friend.last_active = cached.last_active;
      friend.is_playing = cached.is_playing;
      friend.is_practicing = cached.is_practicing;
    }
    if (window.sb) {
      window.sb.from('profiles').select('last_active,is_playing,is_practicing').eq('id', friend.id).single()
        .then(({ data }) => {
          if (!data || currentFriendProfile !== friend) return;
          friend.last_active = data.last_active;
          friend.is_playing = data.is_playing;
          friend.is_practicing = data.is_practicing;
          _applyFriendPanelStatus(friend);
        }).catch(() => {});
    }
  }

  // Friend's GloboReto streak — not in the friends-list/rankings selects
  // (partial), so it's fetched separately, small.
  if (window.sb && friend.id) {
    window.sb.from('profiles').select('gq_streak_count,gq_streak_last_date').eq('id', friend.id).single()
      .then(({ data }) => {
        if (typeof window.gqRefreshFriendStreakBadge === 'function') window.gqRefreshFriendStreakBadge(data);
      }).catch(() => {
        if (typeof window.gqRefreshFriendStreakBadge === 'function') window.gqRefreshFriendStreakBadge(null);
      });
  } else if (typeof window.gqRefreshFriendStreakBadge === 'function') {
    window.gqRefreshFriendStreakBadge(null);
  }

  const pic = document.getElementById('loading-friend-pic');
  if (pic) pic.src = friend.avatar;
  window.CustomizeAssets?.applyFrame(document.getElementById('loading-friend-pic-wrap'), friend.frameCode || '0001');
  const friendPanelImg = document.querySelector('#loading-friend-group .loading-howtotable');
  if (friendPanelImg) friendPanelImg.src = window.CustomizeAssets?.panelUrl(friend.panelCode || '0001');
  const fBadge = document.getElementById('loading-friend-supporter-badge');
  if (fBadge) fBadge.style.display = friend.is_supporter ? '' : 'none';
  setText('loading-friend-name', friend.name);
  setText('loading-friend-total', friend.score.toLocaleString());
  setText('loading-friend-play-count', tn('profile.friendPlayed', friend.play_count || 0));
  const fvsEl = document.getElementById('loading-friend-vs-record');
  if (fvsEl) {
    const fw = friend.vs_wins || 0, fl = friend.vs_losses || 0;
    if (fw > 0 || fl > 0) {
      fvsEl.style.display = '';
      fvsEl.innerHTML = t('profile.vsRecord', { w: `<span class="vs-w">${fw}</span>`, l: `<span class="vs-l">${fl}</span>` });
    } else {
      fvsEl.style.display = 'none';
    }
  }

  const modeHs  = [friend.hs_flags||0, friend.hs_shapes||0, friend.hs_cities||0, friend.hs_monuments||0];
  const avgSums  = [friend.avg_sum_flags||0, friend.avg_sum_shapes||0, friend.avg_sum_cities||0, friend.avg_sum_monuments||0];
  const avgCounts= [friend.play_count_flags||0, friend.play_count_shapes||0, friend.play_count_cities||0, friend.play_count_monuments||0];
  modeHs.forEach((hs, k) => {
    // loading-friend-avg* = Highscore column, loading-friend-hs* = Average column (inverted IDs in HTML)
    setText('loading-friend-avg' + (k + 1), hs.toLocaleString());
    const avg = avgCounts[k] > 0 ? Math.round(avgSums[k] / avgCounts[k]) : hs;
    setText('loading-friend-hs'  + (k + 1), avg.toLocaleString());
  });

  const rk = (typeof getRank === 'function') ? getRank(friend.score) : null;
  const rankImg = document.getElementById('loading-friend-rank');
  if (rankImg && rk) rankImg.src = rk.img;
  const rankLabel = document.getElementById('loading-friend-rank-label');
  if (rankLabel && rk) {
    rankLabel.textContent = rk.name;
    const maxWidth = (rankImg?.offsetWidth || 240) * 1.15;
    let size = 4;
    rankLabel.style.fontSize = size + 'cqmin';
    while (rankLabel.scrollWidth > maxWidth && size > 1.6) {
      size -= 0.1;
      rankLabel.style.fontSize = size + 'cqmin';
    }
  }

  const friendRankBadge = document.getElementById('loading-friend-rank-badge');
  const friendPlayCountEl = document.getElementById('loading-friend-play-count');
  if (friendRankBadge) {
    if (friend.id && typeof window.getGlobalRankForId === 'function') {
      window.getGlobalRankForId(friend.id).then(pos => {
        if (currentFriendProfile !== friend || !pos) { friendRankBadge.style.display = 'none'; _centerBadgeWithText(friendPlayCountEl, friendRankBadge, 'before'); return; }
        friendRankBadge.style.display = '';
        const cupEl = document.getElementById('loading-friend-rank-cup');
        const numEl = document.getElementById('loading-friend-rank-num');
        if (cupEl) cupEl.src = `images/cups/${window._cupForRank(pos)}.png`;
        if (numEl) numEl.textContent = '#' + pos;
        _centerBadgeWithText(friendPlayCountEl, friendRankBadge, 'before');
      }).catch(() => { friendRankBadge.style.display = 'none'; _centerBadgeWithText(friendPlayCountEl, friendRankBadge, 'before'); });
    } else {
      friendRankBadge.style.display = 'none';
      _centerBadgeWithText(friendPlayCountEl, friendRankBadge, 'before');
    }
  }
  const friendFlagBadge = document.getElementById('loading-friend-flag-badge');
  if (friendFlagBadge) {
    const flagUrl = window.flagUrlForCountryCode?.(friend.country_code);
    const friendNameWrap = document.querySelector('#loading-friend-group .loading-name-wrap');
    if (flagUrl) {
      friendFlagBadge.style.display = '';
      const img = document.getElementById('loading-friend-flag-badge-img');
      if (img) img.src = flagUrl;
      _centerBadgeWithText(friendNameWrap, friendFlagBadge, 'after');
    } else {
      friendFlagBadge.style.display = 'none';
      _centerBadgeWithText(friendNameWrap, friendFlagBadge, 'after');
    }
  }

  updateFriendButtons();
  const friendGroup = document.getElementById('loading-friend-group');
  if (friendGroup) {
    friendGroup.classList.remove('table-gone');
    _raiseFriendPanelIfOverGroup(friendGroup);
    _applyFriendPanelStatus(friend);
  }
  if (friend.id) _startFriendStatusPoll(friend.id);
  // Lets add-ons react to whichever profile is showing (e.g. the dev panel's
  // Ban button, js/menu/devpan.js) without wrapping this function — it's
  // called directly from the friends list, not only via window.
  document.dispatchEvent(new CustomEvent('friendProfileOpened', { detail: friend }));
}
window.openFriendProfile = openFriendProfile;

function _clearFriendPanel() {
  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const pic = document.getElementById('loading-friend-pic');
  if (pic) pic.src = 'images/profilepic/ppdefault.png';
  const fBadge = document.getElementById('loading-friend-supporter-badge');
  if (fBadge) fBadge.style.display = 'none';
  setText('loading-friend-name', '');
  setText('loading-friend-total', '—');
  setText('loading-friend-play-count', '');
  [1,2,3,4].forEach(k => { setText('loading-friend-avg'+k,'—'); setText('loading-friend-hs'+k,'—'); });
  const rankImg = document.getElementById('loading-friend-rank');
  if (rankImg) rankImg.src = 'images/ranks/1.png';
  const rankLabel = document.getElementById('loading-friend-rank-label');
  if (rankLabel) rankLabel.textContent = '';
  const vsEl = document.getElementById('loading-friend-vs-record');
  if (vsEl) vsEl.style.display = 'none';
  const friendRankBadge = document.getElementById('loading-friend-rank-badge');
  if (friendRankBadge) friendRankBadge.style.display = 'none';
  const friendFlagBadge = document.getElementById('loading-friend-flag-badge');
  if (friendFlagBadge) friendFlagBadge.style.display = 'none';
  const statusEl = document.getElementById('loading-friend-status');
  if (statusEl) { statusEl.textContent = ''; statusEl.className = 'loading-friend-status'; }
  const actions = document.getElementById('loading-friend-actions');
  if (actions) actions.style.visibility = 'hidden';
}

function _showFriendPanelError(persistent = false) {
  const panel = document.getElementById('loading-friend-group');
  if (!panel) return;
  let overlay = panel.querySelector('.friend-error-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'friend-error-overlay';
    panel.appendChild(overlay);
  }
  overlay.textContent = typeof t === 'function'
    ? t('social.profileUnavailable', 'No se ha podido cargar el perfil, por favor inténtalo más tarde')
    : 'No se ha podido cargar el perfil, por favor inténtalo más tarde';
  overlay.classList.add('visible');
  if (!persistent) setTimeout(() => overlay.classList.remove('visible'), 3000);
}

// ── Friend profile relationship buttons ─────────────────────────────────────
function updateFriendButtons() {
  const actions  = document.getElementById('loading-friend-actions');
  const favBtn   = document.getElementById('loading-friend-fav');
  const relBtn   = document.getElementById('loading-friend-rel');
  const blockBtn = document.getElementById('loading-friend-block');
  if (!actions || !currentFriendProfile) return;
  const f = currentFriendProfile;
  const status = relStatus(f);
  const favs = getSocialFavs();

  const statusEl = document.getElementById('loading-friend-status');
  if (statusEl) {
    if (status === 'friend') {
      const st = getStatusObj(f);
      statusEl.style.display = '';
      statusEl.textContent = socialStatusText(f);
      statusEl.className = 'loading-friend-status ' + st.cls;
    } else {
      statusEl.style.display = 'none';
      statusEl.textContent = '';
    }
  }

  actions.classList.toggle('is-blocked', status === 'blocked');

  if (status === 'friend') {
    favBtn.classList.remove('hidden');
    favBtn.src = favs.has(f.id) ? 'images/bestfriend2.png' : 'images/bestfriend.png';
  } else {
    favBtn.classList.add('hidden');
  }

  if (status === 'friend')       relBtn.src = 'images/nofriend.png';
  else if (status === 'request') relBtn.src = 'images/friendreq.png';
  else if (status === 'sent')    relBtn.src = 'images/friendsent.png';
  else                           relBtn.src = 'images/friendadd.png';

  blockBtn.src = status === 'blocked' ? 'images/friendunblock.png' : 'images/friendblock.png';
}

// Reusable confirmation popup (yes/no).
function showFriendConfirm(text, onYes, showClose = false, onNo = null) {
  const popup = document.getElementById('friend-confirm-popup');
  const txt   = document.getElementById('friend-confirm-text');
  const yes   = document.getElementById('friend-confirm-yes');
  const no    = document.getElementById('friend-confirm-no');
  const xbtn  = document.getElementById('friend-confirm-close');
  if (!popup) return;
  txt.textContent = text;
  popup.style.display = 'flex';
  if (xbtn) xbtn.style.display = showClose ? 'block' : 'none';
  const close = () => { popup.style.display = 'none'; yes.onclick = null; no.onclick = null; if (xbtn) xbtn.onclick = null; };
  yes.onclick = () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); close(); onYes(); };
  no.onclick  = () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); close(); if (onNo) onNo(); };
  if (xbtn) xbtn.onclick = () => { sfxCheck.currentTime = 0; sfxPlay(sfxCheck); close(); };
}

function refreshSocialAfterRel() {
  updateFriendButtons();
  updateSocialTabCounts();
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
  renderBlockedList();
  renderSentList();
}

['loading-friend-fav', 'loading-friend-rel', 'loading-friend-block'].forEach(id => {
  document.getElementById(id)?.addEventListener('mouseenter', () => {
    sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
  });
});

// Best friend button: toggles favorite.
document.getElementById('loading-friend-fav')?.addEventListener('click', () => {
  if (!currentFriendProfile || relStatus(currentFriendProfile) !== 'friend') return;
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const favs = getSocialFavs();
  if (favs.has(currentFriendProfile.id)) favs.delete(currentFriendProfile.id);
  else favs.add(currentFriendProfile.id);
  saveSocialFavs(favs);
  refreshSocialAfterRel();
});

// Apply an optimistic change to socialData and refresh the panel instantly,
// then sync with the server in the background.
function _optimisticRelUpdate(action, fp) {
  const id = fp.id;
  const removeFromAll = () => {
    socialData.friends  = socialData.friends.filter(x => x.id !== id);
    socialData.requests = socialData.requests.filter(x => x.id !== id);
    socialData.sent     = socialData.sent.filter(x => x.id !== id);
    socialData.blocked  = socialData.blocked.filter(x => x.id !== id);
  };
  if (action === 'remove' || action === 'reject' || action === 'cancel' || action === 'unblock') {
    removeFromAll();
  } else if (action === 'block') {
    removeFromAll();
    socialData.blocked.push({ ...fp, friendshipId: fp.friendshipId });
  } else if (action === 'accept') {
    socialData.requests = socialData.requests.filter(x => x.id !== id);
    socialData.sent     = socialData.sent.filter(x => x.id !== id);
    socialData.friends.push({ ...fp });
  } else if (action === 'send') {
    socialData.sent.push({ ...fp, friendshipId: null });
  }
  updateFriendButtons();
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
  updateSocialTabCounts();
  if (!document.getElementById('loading-blocked-group')?.classList.contains('table-gone')) renderBlockedList();
  if (!document.getElementById('loading-sent-group')?.classList.contains('table-gone'))    renderSentList();
}

// Middle button: add / accept / cancel / remove friend.
document.getElementById('loading-friend-rel')?.addEventListener('click', () => {
  if (!currentFriendProfile) return;
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const fp = currentFriendProfile;
  const status = relStatus(fp);
  if (status === 'blocked') return;
  if (status === 'friend') {
    showFriendConfirm(t('confirm.removeFriend', { name: fp.name }), () => {
      const favs = getSocialFavs(); favs.delete(fp.id); saveSocialFavs(favs);
      _optimisticRelUpdate('remove', fp);
      // Don't call loadSocialData in .then(): the delete and an immediate
      // re-fetch race (Supabase hasn't propagated the write to the read layer).
      // The optimistic update already removed the friend. The Realtime event
      // confirms later.
      window.sbDeleteFriendship(fp.friendshipId, window._sbUserId, fp.id)
        .catch(e => { console.warn('[social] removeFriend:', e); loadSocialData(false); });
    });
  } else if (status === 'request') {
    showFriendConfirm(t('confirm.acceptRequest', { name: fp.name }), () => {
      _optimisticRelUpdate('accept', fp);
      window.sbAcceptRequest(fp.friendshipId)
        .then(() => loadSocialData(false))
        .catch(e => { console.warn('[social] acceptRequest:', e); loadSocialData(false); });
    }, true, () => {
      _optimisticRelUpdate('reject', fp);
      window.sbDeleteFriendship(fp.friendshipId, window._sbUserId, fp.id)
        .then(() => loadSocialData(false))
        .catch(e => { console.warn('[social] rejectRequest:', e); loadSocialData(false); });
    });
  } else if (status === 'sent') {
    showFriendConfirm(t('confirm.cancelSent', { name: fp.name }), () => {
      _optimisticRelUpdate('cancel', fp);
      window.sbDeleteFriendship(fp.friendshipId, window._sbUserId, fp.id)
        .then(() => loadSocialData(false))
        .catch(e => { console.warn('[social] cancelSent:', e); loadSocialData(false); });
    });
  } else {
    _optimisticRelUpdate('send', fp);
    window.sbSendFriendRequest(window._sbUserId, fp.name)
      .then(() => loadSocialData(false))
      .catch(e => { console.warn('[social] sendRequest:', e); loadSocialData(false); _showFriendPanelError(); });
  }
});

// Block / unblock button.
document.getElementById('loading-friend-block')?.addEventListener('click', () => {
  if (!currentFriendProfile) return;
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const fp = currentFriendProfile;
  const status = relStatus(fp);
  if (status === 'blocked') {
    showFriendConfirm(t('confirm.unblock', { name: fp.name }), () => {
      _optimisticRelUpdate('unblock', fp);
      window.sbDeleteFriendship(fp.friendshipId, window._sbUserId, fp.id)
        .then(() => loadSocialData(false))
        .catch(e => { console.warn('[social] unblock:', e); loadSocialData(false); });
    });
  } else {
    showFriendConfirm(t('confirm.block', { name: fp.name }), () => {
      const favs = getSocialFavs(); favs.delete(fp.id); saveSocialFavs(favs);
      _optimisticRelUpdate('block', fp);
      window.sbBlockUser(window._sbUserId, fp.id, fp.friendshipId)
        .then(() => loadSocialData(false))
        .catch(e => { console.warn('[social] block:', e); loadSocialData(false); });
    });
  }
});

document.getElementById('loading-friend-back-wrap')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap = document.getElementById('loading-friend-back-wrap');
  wrap.classList.add('confirm-pressed');
  setTimeout(() => wrap.classList.remove('confirm-pressed'), 50);
  clearInterval(_friendStatusInterval);
  const friendGroup = document.getElementById('loading-friend-group');
  friendGroup?.classList.add('table-gone');
  friendGroup?.querySelector('.friend-error-overlay')?.classList.remove('visible');
  const actions = document.getElementById('loading-friend-actions');
  if (actions) actions.style.visibility = '';
});

document.getElementById('loading-social-search-input')?.addEventListener('input', (e) => {
  renderSocial(e.target.value);
});

const SOCIAL_SORTS = [
  { value: 'conn',       key: 'sort.conn'      },
  { value: 'score-desc', key: 'sort.scoreDesc' },
  { value: 'score-asc',  key: 'sort.scoreAsc'  },
  { value: 'name-asc',   key: 'sort.nameAsc'   },
  { value: 'name-desc',  key: 'sort.nameDesc'  },
];
function socialSortLabel() {
  const cur = SOCIAL_SORTS.find(s => s.value === socialSort);
  return cur ? t(cur.key) : t('sort.conn');
}
document.getElementById('loading-social-sort')?.addEventListener('click', () => {
  const s = sfxSelect.cloneNode();
  s.volume = sfxSelect.volume;
  s.play();
  const idx = SOCIAL_SORTS.findIndex(s => s.value === socialSort);
  const next = SOCIAL_SORTS[(idx + 1) % SOCIAL_SORTS.length];
  socialSort = next.value;
  localStorage.setItem('socialSort', socialSort);
  const btn = document.getElementById('loading-social-sort');
  if (btn) btn.textContent = socialSortLabel();
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
});

(() => {
  const btn = document.getElementById('loading-social-sort');
  if (btn) btn.textContent = socialSortLabel();
})();

document.getElementById('loading-social-tab-friends')?.addEventListener('click', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
  socialActiveTab = 'friends';
  document.querySelectorAll('.loading-social-tab').forEach(t => t.classList.remove('active'));
  document.getElementById('loading-social-tab-friends').classList.add('active');
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
});

document.getElementById('loading-social-tab-requests')?.addEventListener('click', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
  socialActiveTab = 'requests';
  document.querySelectorAll('.loading-social-tab').forEach(t => t.classList.remove('active'));
  document.getElementById('loading-social-tab-requests').classList.add('active');
  renderSocial(document.getElementById('loading-social-search-input')?.value || '');
});

// ── Add Friend panel ────────────────────────────────────────────────────────
document.getElementById('loading-social-invite')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const input = document.getElementById('loading-addfriend-input');
  const fb = document.getElementById('loading-addfriend-feedback');
  if (input) input.value = '';
  if (fb) fb.className = 'loading-addfriend-feedback';
  document.getElementById('loading-addfriend-group')?.classList.remove('table-gone');
  input?.focus();
});

let _sendingFriendRequest = false;
async function sendFriendRequest() {
  // Real guard: the button is disabled but the input has its own Enter listener
  // calling this directly (bypassing the <button>), so "disabled" alone doesn't
  // prevent overlapping requests.
  if (_sendingFriendRequest) return;
  const input = document.getElementById('loading-addfriend-input');
  const fb = document.getElementById('loading-addfriend-feedback');
  const name = (input?.value || '').trim();
  if (!fb) return;
  if (!name) {
    fb.textContent = t('social.typeName');
    fb.className = 'loading-addfriend-feedback err show';
    return;
  }
  if (!window._accountLoggedIn || !window._sbUserId) {
    fb.textContent = 'Debes iniciar sesión';
    fb.className = 'loading-addfriend-feedback err show';
    return;
  }
  const myName = window._sbProfile?.username || '';
  if (name.toLowerCase() === myName.toLowerCase()) {
    fb.textContent = 'No puedes agregarte a ti mismo';
    fb.className = 'loading-addfriend-feedback err show';
    return;
  }
  if (socialData.sent.some(s => s.name.toLowerCase() === name.toLowerCase())) {
    fb.textContent = t('social.alreadySent');
    fb.className = 'loading-addfriend-feedback err show';
    return;
  }
  if (socialData.friends.some(f => f.name.toLowerCase() === name.toLowerCase()) ||
      socialData.requests.some(r => r.name.toLowerCase() === name.toLowerCase())) {
    fb.textContent = t('social.alreadyInList');
    fb.className = 'loading-addfriend-feedback err show';
    return;
  }
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  _sendingFriendRequest = true;
  const sendBtn = document.getElementById('loading-addfriend-send');
  // No feedback text here: the button already says "Sending..." — showing the
  // same below (no CSS color for this state, so it came out white/illegible)
  // was redundant and confusing.
  fb.textContent = '';
  fb.className = 'loading-addfriend-feedback';
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.textContent = t('social.sending');
    sendBtn.style.opacity = '0.6';
    sendBtn.style.cursor = 'not-allowed';
    sendBtn.style.pointerEvents = 'none';
  }
  if (input) input.disabled = true;
  try {
    // .then(() => true): sbSendFriendRequest resolves undefined on success
    // (returns nothing), which would collide with the undefined withConnTimeout
    // uses to mark a timeout — with this, real success is always `true`.
    const _p = window.sbSendFriendRequest(window._sbUserId, name).then(() => true);
    const result = typeof window.withConnTimeout === 'function' ? await window.withConnTimeout(_p, 6000) : await _p;
    if (result === undefined) return; // timeout: error bubble already shown, nothing more to say here
    fb.textContent = t('social.requestSent', { name });
    fb.className = 'loading-addfriend-feedback ok show';
    if (input) input.value = '';
    await loadSocialData(false);
  } catch (e) {
    fb.textContent = e.message === 'Usuario no encontrado' ? 'Usuario no encontrado' : 'Ha ocurrido un error, por favor inténtelo más tarde';
    fb.className = 'loading-addfriend-feedback err show';
  } finally {
    _sendingFriendRequest = false;
    if (input) input.disabled = false;
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = t('social.sendRequest');
      sendBtn.style.opacity = '';
      sendBtn.style.cursor = '';
      sendBtn.style.pointerEvents = '';
    }
  }
}

document.getElementById('loading-addfriend-send')?.addEventListener('click', sendFriendRequest);
document.getElementById('loading-addfriend-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); sendFriendRequest(); }
});

document.getElementById('loading-addfriend-back-wrap')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap = document.getElementById('loading-addfriend-back-wrap');
  wrap.classList.add('confirm-pressed');
  setTimeout(() => wrap.classList.remove('confirm-pressed'), 50);
  document.getElementById('loading-addfriend-group')?.classList.add('table-gone');
});

// ── Blocked board ───────────────────────────────────────────────────────────
let blockedSort = 'az';
function renderBlockedList() {
  const list = document.getElementById('loading-blocked-list');
  if (!list) return;
  const filter = (document.getElementById('loading-blocked-search-input')?.value || '').toLowerCase();
  list.innerHTML = '';
  const entries = socialData.blocked
    .filter(b => b.name.toLowerCase().includes(filter))
    .slice()
    .sort((a, b) => blockedSort === 'za' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name));
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading-social-empty';
    empty.textContent = socialData.blocked.length === 0 ? t('social.noBlocked') : t('social.noResults');
    list.appendChild(empty);
    return;
  }
  entries.forEach((b) => {
    const row = document.createElement('div');
    row.className = 'loading-social-row is-blocked-row' + (window.CUSTOMIZE_CELL_LIGHT_TEXT?.has(b.cellCode) ? ' cell-light-text' : '');
    row.dataset.friendId = b.id;
    row.style.setProperty('--cust-cell', `url('${window.CustomizeAssets.cellUrl(b.cellCode)}')`);
    row.innerHTML =
      window._socialAvatarHtml(b.avatar, b.frameCode) +
      `<div class="loading-social-info">` +
        `<span class="loading-social-name">${escHtml(b.name)}</span>` +
        `<span class="loading-social-status">${t('social.blockedStatus')}</span>` +
      `</div>` +
      `<div class="loading-social-score">` +
        `<img class="loading-social-points" src="images/points.png" alt="" draggable="false" oncontextmenu="return false">` +
        `<span class="loading-social-score-val">${b.score.toLocaleString()}</span>` +
      `</div>` +
      `<span class="loading-social-rankname">${(typeof getRank === 'function' ? getRank(b.score).name : '')}</span>` +
      `<img class="loading-social-emote" src="${(typeof getRank === 'function' ? getRank(b.score).img : 'images/ranks/1.png')}" alt="" draggable="false" oncontextmenu="return false">`;
    row.addEventListener('click', () => openFriendProfile(b));
    list.appendChild(row);
  });
}

// Block/restore clicks on the friends list.
function setSocialListClickable(on) {
  const list = document.getElementById('loading-social-list');
  if (list) list.style.pointerEvents = on ? '' : 'none';
}

document.getElementById('loading-social-blockbtn')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  renderBlockedList();
  setSocialListClickable(false);
  document.getElementById('loading-blocked-group')?.classList.remove('table-gone');
});
document.getElementById('loading-social-blockbtn')?.addEventListener('mouseenter', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
});

document.getElementById('loading-blocked-back-wrap')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap = document.getElementById('loading-blocked-back-wrap');
  wrap.classList.add('confirm-pressed');
  setTimeout(() => wrap.classList.remove('confirm-pressed'), 50);
  document.getElementById('loading-blocked-group')?.classList.add('table-gone');
  setSocialListClickable(true);
});

document.getElementById('loading-blocked-search-input')?.addEventListener('input', () => renderBlockedList());

document.getElementById('loading-blocked-sort')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  blockedSort = blockedSort === 'az' ? 'za' : 'az';
  const btn = document.getElementById('loading-blocked-sort');
  if (btn) btn.textContent = blockedSort === 'az' ? 'A-Z' : 'Z-A';
  renderBlockedList();
});
document.getElementById('loading-blocked-sort')?.addEventListener('mouseenter', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
});

// ── Sent (pending) requests board ───────────────────────────────────────────
let sentSort = 'az';
function renderSentList() {
  const list = document.getElementById('loading-sent-list');
  if (!list) return;
  const filter = (document.getElementById('loading-sent-search-input')?.value || '').toLowerCase();
  list.innerHTML = '';
  const entries = socialData.sent
    .filter(s => s.name.toLowerCase().includes(filter))
    .slice()
    .sort((a, b) => sentSort === 'za' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name));
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading-social-empty';
    empty.textContent = socialData.sent.length === 0 ? t('social.noSent') : t('social.noResults');
    list.appendChild(empty);
    return;
  }
  entries.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'loading-social-row' + (window.CUSTOMIZE_CELL_LIGHT_TEXT?.has(s.cellCode) ? ' cell-light-text' : '');
    row.dataset.friendId = s.id;
    row.style.setProperty('--cust-cell', `url('${window.CustomizeAssets.cellUrl(s.cellCode)}')`);
    row.innerHTML =
      window._socialAvatarHtml(s.avatar, s.frameCode) +
      `<div class="loading-social-info">` +
        `<span class="loading-social-name">${escHtml(s.name)}</span>` +
        `<span class="loading-social-status">${t('social.pendingStatus')}</span>` +
      `</div>` +
      `<div class="loading-social-score">` +
        `<img class="loading-social-points" src="images/points.png" alt="" draggable="false" oncontextmenu="return false">` +
        `<span class="loading-social-score-val">${s.score.toLocaleString()}</span>` +
      `</div>` +
      `<span class="loading-social-rankname">${(typeof getRank === 'function' ? getRank(s.score).name : '')}</span>` +
      `<img class="loading-social-emote" src="${(typeof getRank === 'function' ? getRank(s.score).img : 'images/ranks/1.png')}" alt="" draggable="false" oncontextmenu="return false">`;
    row.addEventListener('click', () => openFriendProfile(s));
    list.appendChild(row);
  });
}

document.getElementById('loading-social-sentbtn')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  renderSentList();
  setSocialListClickable(false);
  document.getElementById('loading-sent-group')?.classList.remove('table-gone');
});
document.getElementById('loading-social-sentbtn')?.addEventListener('mouseenter', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
});

document.getElementById('loading-sent-back-wrap')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  const wrap = document.getElementById('loading-sent-back-wrap');
  wrap.classList.add('confirm-pressed');
  setTimeout(() => wrap.classList.remove('confirm-pressed'), 50);
  document.getElementById('loading-sent-group')?.classList.add('table-gone');
  setSocialListClickable(true);
});

document.getElementById('loading-sent-search-input')?.addEventListener('input', () => renderSentList());

document.getElementById('loading-sent-sort')?.addEventListener('click', () => {
  sfxCheck.currentTime = 0; sfxPlay(sfxCheck);
  sentSort = sentSort === 'az' ? 'za' : 'az';
  const btn = document.getElementById('loading-sent-sort');
  if (btn) btn.textContent = sentSort === 'az' ? 'A-Z' : 'Z-A';
  renderSentList();
});
document.getElementById('loading-sent-sort')?.addEventListener('mouseenter', () => {
  sfxSelect.currentTime = 0; sfxPlay(sfxSelect);
});

// On language change, re-render the dynamic content of the social/profile panel.
if (typeof onLangChange === 'function') onLangChange(() => {
  try { const sb = document.getElementById('loading-social-sort'); if (sb) sb.textContent = socialSortLabel(); } catch (e) {}
  try { updateSocialTabCounts(); } catch (e) {}
  try { renderSocial(document.getElementById('loading-social-search-input')?.value || ''); } catch (e) {}
  try { renderBlockedList(); } catch (e) {}
  try { renderSentList(); } catch (e) {}
  try { if (typeof refreshProfileStats === 'function') refreshProfileStats(); } catch (e) {}
  try { updateFriendButtons(); } catch (e) {}
  try { _updateProfileBtnLabel(); } catch (e) {}
});
