/* =============================================
   IGNOU BUDDY - COMMON JAVASCRIPT
   Supabase Auth, DB, Realtime, Core Logic
   ============================================= */

/* ---- SUPABASE CONFIG ---- */
// Replace with your actual Supabase project credentials
const SUPABASE_URL = 'https://YOUR_PROJECT.supabase.co';
const SUPABASE_ANON_KEY = 'YOUR_ANON_KEY';

// Initialize Supabase client
let supabase;
try {
  const { createClient } = window.supabase_js || supabaseJs;
  supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true }
  });
} catch (e) {
  console.warn('Supabase not initialized. Use demo mode.');
}

/* ---- APP STATE ---- */
const AppState = {
  user: null,
  profile: null,
  currentSection: 'home',
  notifications: [],
  unreadNotifCount: 0,
  unreadMessages: {},
  activeGroupId: null,
  realtimeChannels: {},
  typingTimers: {},
  WHATSAPP_SUPPORT: 'https://wa.me/919999999999?text=Hi%2C%20I%20need%20help%20with%20IGNOU%20Buddy'
};

/* ---- PROGRAMME CONFIG ---- */
const PROGRAMMES = ['BCA','MCA','BAG','BCOMG','BSCG','MCOM','MEG','MHD','MAPC','MSW','PGDCA','Others'];
const SEMESTERS_MAP = {
  BCA: 6, MCA: 4, BAG: 6, BCOMG: 6, BSCG: 6,
  MCOM: 4, MEG: 4, MHD: 4, MAPC: 4, MSW: 4, PGDCA: 2, Others: 6
};
const REGIONAL_CENTRES = [
  'Delhi-1 (RC-29)', 'Delhi-2 (RC-07)', 'Mumbai (RC-49)', 'Kolkata (RC-28)',
  'Chennai (RC-44)', 'Hyderabad (RC-42)', 'Ahmedabad (RC-09)', 'Bengaluru (RC-41)',
  'Pune (RC-01)', 'Jaipur (RC-36)', 'Lucknow (RC-39)', 'Patna (RC-32)',
  'Bhopal (RC-37)', 'Ranchi (RC-23)', 'Chandigarh (RC-05)', 'Others'
];
const SESSIONS = [
  'January 2024', 'July 2024', 'January 2025',
  'July 2025', 'January 2026', 'July 2026',
  'January 2027', 'July 2027'
];

/* ============================================
   SEMESTER CALCULATION
   ============================================= */
function calculateSemester(programme, admissionSession) {
  if (!admissionSession) return 1;
  const [month, year] = admissionSession.split(' ');
  const admissionDate = new Date(parseInt(year), month === 'January' ? 0 : 6, 1);
  const now = new Date();
  const monthsDiff = (now.getFullYear() - admissionDate.getFullYear()) * 12
    + (now.getMonth() - admissionDate.getMonth());
  const semester = Math.floor(monthsDiff / 6) + 1;
  const maxSem = SEMESTERS_MAP[programme] || 6;
  return Math.min(Math.max(semester, 1), maxSem);
}

/* ============================================
   AUTHENTICATION
   ============================================= */

// Register new user
async function registerUser(formData) {
  const { fullName, mobile, email, password, programme, regionalCentre, admissionSession } = formData;
  const semester = calculateSemester(programme, admissionSession);

  if (!supabase) return { error: 'Supabase not configured. Please set up your credentials.' };

  // Sign up
  const { data: authData, error: authError } = await supabase.auth.signUp({
    email, password,
    options: { data: { name: fullName } }
  });
  if (authError) return { error: authError.message };

  // Create profile
  const { error: profileError } = await supabase.from('profiles').insert({
    id: authData.user.id,
    name: fullName,
    mobile,
    email,
    programme,
    regional_centre: regionalCentre,
    admission_session: admissionSession,
    semester
  });
  if (profileError) return { error: profileError.message };

  // Auto-join programme chat room
  await autoJoinDefaultGroups(authData.user.id, programme);

  return { data: authData };
}

// Login
async function loginUser(email, password) {
  if (!supabase) return { error: 'Supabase not configured.' };
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  return { data, error: error?.message };
}

// Logout
async function logoutUser() {
  if (supabase) await supabase.auth.signOut();
  AppState.user = null;
  AppState.profile = null;
  // Unsubscribe all realtime channels
  Object.values(AppState.realtimeChannels).forEach(ch => {
    if (supabase) supabase.removeChannel(ch);
  });
  AppState.realtimeChannels = {};
  window.location.href = '/login/';
}

// Forgot password
async function resetPassword(email) {
  if (!supabase) return { error: 'Supabase not configured.' };
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/login/?mode=reset`
  });
  return { error: error?.message };
}

// Get current session
async function getSession() {
  if (!supabase) return null;
  const { data: { session } } = await supabase.auth.getSession();
  return session;
}

// Auto-redirect if logged in (for login page)
async function redirectIfLoggedIn() {
  const session = await getSession();
  if (session) window.location.href = '/dashboard/';
}

// Require auth (for protected pages)
async function requireAuth() {
  const session = await getSession();
  if (!session) {
    window.location.href = '/login/';
    return null;
  }
  AppState.user = session.user;
  return session.user;
}

/* ============================================
   PROFILE MANAGEMENT
   ============================================= */

async function fetchProfile(userId) {
  if (!supabase || !userId) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();
  if (error) return null;
  AppState.profile = data;
  return data;
}

async function updateProfile(userId, updates) {
  if (!supabase) return { error: 'Not configured' };
  // Recalculate semester if session changed
  if (updates.admission_session || updates.programme) {
    const profile = AppState.profile || {};
    const prog = updates.programme || profile.programme;
    const session = updates.admission_session || profile.admission_session;
    updates.semester = calculateSemester(prog, session);
  }
  const { data, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('id', userId)
    .select()
    .single();
  if (data) AppState.profile = data;
  return { data, error: error?.message };
}

async function changePassword(newPassword) {
  if (!supabase) return { error: 'Not configured' };
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  return { error: error?.message };
}

function getInitials(name) {
  if (!name) return '?';
  return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
}

/* ============================================
   ASSIGNMENTS
   ============================================= */

async function fetchAssignments(programme, filters = {}) {
  if (!supabase) return getMockAssignments(programme);
  let query = supabase.from('assignments').select('*').eq('programme', programme).order('created_at', { ascending: false });
  if (filters.session) query = query.eq('session', filters.session);
  if (filters.search) query = query.ilike('course_code', `%${filters.search}%`);
  const { data, error } = await query;
  return error ? [] : data;
}

function getMockAssignments(prog) {
  const courses = {
    BCA: [
      { id: 1, course_code: 'BCS-011', course_name: 'Computer Basics & PC Software', session: 'July 2025', file_url: '#' },
      { id: 2, course_code: 'BCS-012', course_name: 'Basic Mathematics', session: 'July 2025', file_url: '#' },
      { id: 3, course_code: 'MCS-011', course_name: 'Problem Solving & Programming', session: 'January 2025', file_url: '#' },
      { id: 4, course_code: 'MCS-012', course_name: 'Computer Organisation & Assembly Language', session: 'January 2025', file_url: '#' },
    ],
    MCA: [
      { id: 5, course_code: 'MCS-011', course_name: 'Problem Solving & Programming', session: 'July 2025', file_url: '#' },
      { id: 6, course_code: 'MCS-013', course_name: 'Discrete Mathematics', session: 'July 2025', file_url: '#' },
    ]
  };
  return courses[prog] || [
    { id: 99, course_code: 'BEGE-101', course_name: 'From Language to Literature', session: 'July 2025', file_url: '#' },
    { id: 100, course_code: 'BEGC-102', course_name: 'The Story So Far', session: 'July 2025', file_url: '#' },
  ];
}

/* ============================================
   NOTES
   ============================================= */

async function fetchNotes(programme, filters = {}) {
  if (!supabase) return getMockNotes(programme);
  let query = supabase.from('notes').select('*').eq('programme', programme);
  if (filters.course_code) query = query.eq('course_code', filters.course_code);
  const { data, error } = await query;
  return error ? [] : data;
}

function getMockNotes(prog) {
  return [
    { id: 1, course_code: 'Unit-1', title: 'Introduction Notes', file_url: '#', type: 'PDF' },
    { id: 2, course_code: 'Unit-2', title: 'Core Concepts Handwritten', file_url: '#', type: 'Handwritten' },
    { id: 3, course_code: 'Unit-3', title: 'Advanced Topics', file_url: '#', type: 'PDF' },
  ];
}

/* ============================================
   EBOOKS
   ============================================= */

async function fetchEbooks(programme) {
  if (!supabase) return getMockEbooks(programme);
  const { data, error } = await supabase.from('ebooks').select('*').eq('programme', programme);
  return error ? [] : data;
}

function getMockEbooks(prog) {
  return [
    { id: 1, course_code: 'BCS-011', title: 'Computer Basics', cover_url: '', file_url: '#' },
    { id: 2, course_code: 'BCS-012', title: 'Basic Mathematics', cover_url: '', file_url: '#' },
    { id: 3, course_code: 'MCS-011', title: 'Problem Solving', cover_url: '', file_url: '#' },
  ];
}

/* ============================================
   PYQs
   ============================================= */

async function fetchPYQs(programme, filters = {}) {
  if (!supabase) return getMockPYQs(programme);
  let query = supabase.from('pyqs').select('*').eq('programme', programme).order('year', { ascending: false });
  if (filters.year) query = query.eq('year', filters.year);
  if (filters.course_code) query = query.eq('course_code', filters.course_code);
  const { data, error } = await query;
  return error ? [] : data;
}

function getMockPYQs(prog) {
  return [
    { id: 1, course_code: 'BCS-011', year: '2024', semester: '1', file_url: '#' },
    { id: 2, course_code: 'BCS-012', year: '2024', semester: '1', file_url: '#' },
    { id: 3, course_code: 'BCS-011', year: '2023', semester: '1', file_url: '#' },
  ];
}

/* ============================================
   NOTIFICATIONS
   ============================================= */

async function fetchNotifications(programme) {
  if (!supabase) return getMockNotifications();
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .or(`programme.eq.${programme},programme.is.null`)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return getMockNotifications();
  AppState.notifications = data;
  return data;
}

function getMockNotifications() {
  return [
    { id: 1, title: '🎉 New Assignments Uploaded', message: 'July 2025 session assignments are now available for download.', programme: null, created_at: new Date(Date.now() - 3600000).toISOString(), read: false },
    { id: 2, title: '📋 Exam Form Open', message: 'June 2025 TEE exam forms are open. Last date: 15th April 2025.', programme: null, created_at: new Date(Date.now() - 86400000).toISOString(), read: false },
    { id: 3, title: '📊 Result Published', message: 'December 2024 TEE results have been published on ignou.ac.in.', programme: null, created_at: new Date(Date.now() - 172800000).toISOString(), read: true },
    { id: 4, title: '🎫 Hall Ticket Released', message: 'June 2025 TEE hall tickets are available. Download now!', programme: null, created_at: new Date(Date.now() - 259200000).toISOString(), read: true },
  ];
}

function getUnreadNotifCount(notifications) {
  return notifications.filter(n => !n.read).length;
}

async function markNotificationRead(notifId) {
  if (!supabase) return;
  await supabase.from('notifications').update({ read: true }).eq('id', notifId);
}

/* ============================================
   GROUP CHAT
   ============================================= */

async function fetchUserGroups(userId, programme) {
  if (!supabase) return getMockGroups(programme);
  const { data, error } = await supabase
    .from('group_members')
    .select('group:groups(*)')
    .eq('user_id', userId);
  if (error || !data?.length) return getMockGroups(programme);
  return data.map(d => d.group).filter(Boolean);
}

function getMockGroups(programme) {
  const groups = [
    { id: 'ignou-common', name: '🌐 IGNOU Common Chat', description: 'All IGNOU students', type: 'common', member_count: 2453, icon: '🌐' },
    { id: `prog-${programme}`, name: `📚 ${programme} Chat`, description: `${programme} students only`, type: 'programme', member_count: 312, icon: '📚' },
    { id: 'admin-support', name: '🛡️ Admin Support', description: 'Chat with admin', type: 'admin', member_count: 1, icon: '🛡️' },
  ];
  return groups;
}

async function autoJoinDefaultGroups(userId, programme) {
  if (!supabase) return;
  // Join common group and programme group
  const defaultRooms = ['ignou-common', `prog-${programme.toLowerCase()}`];
  for (const roomId of defaultRooms) {
    await supabase.from('group_members').upsert({ user_id: userId, group_id: roomId });
  }
}

async function joinGroupByCode(userId, inviteCode) {
  if (!supabase) return { error: 'Not configured' };
  // Find group by invite code
  const { data: group } = await supabase
    .from('groups')
    .select('*')
    .eq('invite_code', inviteCode)
    .single();
  if (!group) return { error: 'Invalid invite code' };
  const { error } = await supabase
    .from('group_members')
    .upsert({ user_id: userId, group_id: group.id });
  return { data: group, error: error?.message };
}

async function fetchMessages(groupId, limit = 50) {
  if (!supabase) return getMockMessages(groupId);
  const { data, error } = await supabase
    .from('chat_messages')
    .select('*')
    .eq('room_id', groupId)
    .order('created_at', { ascending: true })
    .limit(limit);
  return error ? [] : data;
}

function getMockMessages(groupId) {
  const msgs = [
    { id: 1, user_id: 'other1', user_name: 'Priya Sharma', message: 'Hi everyone! 👋', created_at: new Date(Date.now() - 7200000).toISOString(), is_admin: false },
    { id: 2, user_id: 'other2', user_name: 'Rahul Kumar', message: 'When is the last date for assignment submission?', created_at: new Date(Date.now() - 3600000).toISOString(), is_admin: false },
    { id: 3, user_id: 'admin', user_name: 'Admin', message: '📢 Last date for July 2025 session assignments is 31st October 2025. Please submit on time!', created_at: new Date(Date.now() - 1800000).toISOString(), is_admin: true },
    { id: 4, user_id: 'other3', user_name: 'Anjali Singh', message: 'Thanks! Any PYQs available for BCS-011?', created_at: new Date(Date.now() - 900000).toISOString(), is_admin: false },
  ];
  return msgs;
}

async function sendMessage(groupId, userId, userName, message, replyTo = null) {
  if (!supabase) return { error: 'Not configured' };
  const { data, error } = await supabase
    .from('chat_messages')
    .insert({
      room_id: groupId,
      user_id: userId,
      user_name: userName,
      message,
      reply_to: replyTo
    })
    .select()
    .single();
  return { data, error: error?.message };
}

// Subscribe to realtime messages
function subscribeToGroup(groupId, onMessage, onTyping) {
  if (!supabase) return null;
  const channel = supabase.channel(`group:${groupId}`)
    .on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'chat_messages',
      filter: `room_id=eq.${groupId}`
    }, payload => onMessage(payload.new))
    .on('broadcast', { event: 'typing' }, payload => onTyping && onTyping(payload))
    .subscribe();
  AppState.realtimeChannels[groupId] = channel;
  return channel;
}

function broadcastTyping(groupId, userName) {
  if (!supabase || !AppState.realtimeChannels[groupId]) return;
  AppState.realtimeChannels[groupId].send({
    type: 'broadcast', event: 'typing', payload: { user_name: userName }
  });
}

// Admin-to-user direct message support
async function sendDirectMessage(fromId, fromName, toId, message, isAdmin = false) {
  if (!supabase) return { error: 'Not configured' };
  const roomId = `dm-${[fromId, toId].sort().join('-')}`;
  const { data, error } = await supabase
    .from('chat_messages')
    .insert({
      room_id: roomId,
      user_id: fromId,
      user_name: fromName,
      message,
      is_admin: isAdmin
    })
    .select()
    .single();
  return { data, error: error?.message };
}

/* ============================================
   STATS
   ============================================= */

async function fetchStats(programme) {
  if (!supabase) return { assignments: 24, notes: 18, pyqs: 36, ebooks: 12 };
  const [a, n, p, e] = await Promise.all([
    supabase.from('assignments').select('id', { count: 'exact', head: true }).eq('programme', programme),
    supabase.from('notes').select('id', { count: 'exact', head: true }).eq('programme', programme),
    supabase.from('pyqs').select('id', { count: 'exact', head: true }).eq('programme', programme),
    supabase.from('ebooks').select('id', { count: 'exact', head: true }).eq('programme', programme),
  ]);
  return { assignments: a.count || 0, notes: n.count || 0, pyqs: p.count || 0, ebooks: e.count || 0 };
}

/* ============================================
   UTILITY FUNCTIONS
   ============================================= */

// Toast notification system
function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container') || createToastContainer();
  const toast = document.createElement('div');
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  toast.className = `toast ${type}`;
  toast.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span>${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function createToastContainer() {
  const div = document.createElement('div');
  div.id = 'toast-container';
  document.body.appendChild(div);
  return div;
}

// Format relative time
function timeAgo(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now - date;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function formatTime(dateStr) {
  return new Date(dateStr).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

// Format date for display
function formatDate(dateStr) {
  return new Date(dateStr).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Debounce utility
function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

// Loading overlay
function showLoading() {
  const el = document.getElementById('loading-overlay');
  if (el) el.style.display = 'flex';
}

function hideLoading() {
  const el = document.getElementById('loading-overlay');
  if (el) {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s';
    setTimeout(() => el.style.display = 'none', 300);
  }
}

// Generate invite link
function generateInviteLink(groupId) {
  return `${window.location.origin}/dashboard/?join=${groupId}`;
}

// Copy to clipboard
async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to clipboard!', 'success');
  } catch {
    showToast('Copy failed', 'error');
  }
}

// Escape HTML
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Dark mode toggle
function initTheme() {
  const saved = localStorage.getItem('ib-theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('ib-theme', next);
}

// WhatsApp support button
function openWhatsAppSupport() {
  window.open(AppState.WHATSAPP_SUPPORT, '_blank');
}

/* ============================================
   ADMIN FEATURES (for admin detection)
   ============================================= */

async function isAdmin(userId) {
  if (!supabase) return false;
  const { data } = await supabase
    .from('profiles')
    .select('is_admin')
    .eq('id', userId)
    .single();
  return data?.is_admin === true;
}

async function sendAdminBroadcast(title, message, programme = null) {
  if (!supabase) return { error: 'Not configured' };
  const { data, error } = await supabase
    .from('notifications')
    .insert({ title, message, programme });
  return { data, error: error?.message };
}

async function createAdminGroup(name, description, memberIds) {
  if (!supabase) return { error: 'Not configured' };
  const inviteCode = Math.random().toString(36).slice(2, 8).toUpperCase();
  const { data: group, error } = await supabase
    .from('groups')
    .insert({ name, description, invite_code: inviteCode })
    .select()
    .single();
  if (error) return { error: error.message };

  // Add members
  const memberInserts = memberIds.map(uid => ({ user_id: uid, group_id: group.id, role: 'member' }));
  await supabase.from('group_members').insert(memberInserts);

  return { data: group };
}

/* ============================================
   REALTIME NOTIFICATIONS SUBSCRIPTION
   ============================================= */

function subscribeToNotifications(programme, onNew) {
  if (!supabase) return null;
  const channel = supabase.channel('notifications')
    .on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'notifications'
    }, payload => {
      const n = payload.new;
      if (!n.programme || n.programme === programme) {
        onNew(n);
      }
    })
    .subscribe();
  AppState.realtimeChannels['notifications'] = channel;
  return channel;
}

/* ============================================
   EXPORT / INIT
   ============================================= */

// Initialize theme on load
if (document.readyState !== 'loading') initTheme();
else document.addEventListener('DOMContentLoaded', initTheme);

// Export globals
window.IgnouBuddy = {
  // Auth
  registerUser, loginUser, logoutUser, resetPassword, getSession,
  redirectIfLoggedIn, requireAuth,
  // Profile
  fetchProfile, updateProfile, changePassword, getInitials,
  // Data
  fetchAssignments, fetchNotes, fetchEbooks, fetchPYQs,
  fetchNotifications, getUnreadNotifCount, markNotificationRead, fetchStats,
  // Groups
  fetchUserGroups, joinGroupByCode, fetchMessages,
  sendMessage, subscribeToGroup, broadcastTyping, sendDirectMessage,
  autoJoinDefaultGroups,
  // Admin
  isAdmin, sendAdminBroadcast, createAdminGroup,
  // Realtime
  subscribeToNotifications,
  // Utils
  showToast, timeAgo, formatTime, formatDate, debounce,
  showLoading, hideLoading, generateInviteLink, copyToClipboard,
  escapeHtml, openWhatsAppSupport, toggleTheme, calculateSemester,
  // Constants
  PROGRAMMES, SEMESTERS_MAP, REGIONAL_CENTRES, SESSIONS, AppState
};