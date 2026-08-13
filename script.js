// State global frontend
let nasabahData = [];
let filteredData = [];
let currentFilter = 'semua';
let selectedNasabah = null;
let pendingNasabah = null;

let templatePesan = localStorage.getItem('waTemplate') || "Halo Bapak/Ibu {nama},\n\nKami mengingatkan bahwa gadai dengan nomor kontrak {no_kontrak} akan jatuh tempo pada tanggal {jatuh_tempo}.\n\nTerima kasih.";

// Inisialisasi
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('templateMsg').value = templatePesan.replace(/\\n/g, '\n');
  fetchData();
});

// Deteksi kembali dari WhatsApp
window.addEventListener('focus', () => {
  if (pendingNasabah) {
    document.getElementById('confirmPopup').classList.add('active');
  }
});

// Theme toggle
function toggleTheme() {
  document.body.classList.toggle('dark');
  localStorage.setItem('darkMode', document.body.classList.contains('dark'));
}
if (localStorage.getItem('darkMode') === 'true') document.body.classList.add('dark');

// Fetch semua data
async function fetchData() {
  try {
    const res = await fetch('/api/data');
    nasabahData = await res.json();
    applyFiltersAndSearch();
    updateStats();
  } catch (err) {
    showToast('Gagal memuat data');
  }
}

// Update statistik
function updateStats() {
  const total = nasabahData.length;
  const sudah = nasabahData.filter(n => n.status === 'Sudah').length;
  const belum = total - sudah;
  const today = new Date().toISOString().slice(0, 10);
  const hariIni = nasabahData.filter(n => n.jatuh_tempo === today).length;

  document.getElementById('statsGrid').innerHTML = `
    <div class="stat-card"><div class="number">${total}</div><div class="label">Total Nasabah</div></div>
    <div class="stat-card"><div class="number" style="color:#10b981">${sudah}</div><div class="label">Sudah Follow Up</div></div>
    <div class="stat-card"><div class="number" style="color:#ef4444">${belum}</div><div class="label">Belum Follow Up</div></div>
    <div class="stat-card"><div class="number" style="color:#f59e0b">${hariIni}</div><div class="label">Jatuh Tempo Hari Ini</div></div>
  `;
}

// Filter + Search
function filterAndSearch() {
  applyFiltersAndSearch();
  renderList();
}

function setFilter(filter, el) {
  document.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
  el.classList.add('active');
  currentFilter = filter;
  applyFiltersAndSearch();
  renderList();
}

function applyFiltersAndSearch() {
  const query = document.getElementById('searchInput').value.toLowerCase();
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const dayOfWeek = now.getDay();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1));
  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setDate(startOfWeek.getDate() + 6);

  filteredData = nasabahData.filter(n => {
    if (currentFilter === 'belum' && n.status !== 'Belum') return false;
    if (currentFilter === 'sudah' && n.status !== 'Sudah') return false;
    if (currentFilter === 'hariini' && n.jatuh_tempo !== today) return false;
    if (currentFilter === 'mingguini') {
      if (n.jatuh_tempo < startOfWeek.toISOString().slice(0, 10) || n.jatuh_tempo > endOfWeek.toISOString().slice(0, 10)) return false;
    }
    if (query) {
      return (
        n.nama.toLowerCase().includes(query) ||
        n.no_hp.includes(query) ||
        n.no_kontrak.includes(query)
      );
    }
    return true;
  });
}

// Render list
function renderList() {
  const list = document.getElementById('nasabahList');
  const empty = document.getElementById('emptyState');
  if (filteredData.length === 0) {
    list.innerHTML = '';
    empty.style.display = 'block';
  } else {
    empty.style.display = 'none';
    list.innerHTML = filteredData.map(n => `
      <li class="nasabah-item" onclick="openDetail(${n.id})">
        <div class="nama">${n.nama} <span class="badge ${n.status === 'Sudah' ? 'badge-sudah' : 'badge-belum'}">${n.status}</span></div>
        <div class="meta">
          <span>📱 ${n.no_hp}</span>
          <span>📄 ${n.no_kontrak}</span>
          <span>📅 ${n.jatuh_tempo}</span>
        </div>
      </li>
    `).join('');
  }
}

// Open detail modal
async function openDetail(id) {
  try {
    const res = await fetch('/api/data/' + id);
    selectedNasabah = await res.json();
    document.getElementById('templateMsg').value = templatePesan.replace(/\\n/g, '\n');
    document.getElementById('detailContent').innerHTML = `
      <div class="detail-row"><span class="detail-label">Nama</span><span>${selectedNasabah.nama}</span></div>
      <div class="detail-row"><span class="detail-label">No HP</span><span>${selectedNasabah.no_hp}</span></div>
      <div class="detail-row"><span class="detail-label">No Kontrak</span><span>${selectedNasabah.no_kontrak}</span></div>
      <div class="detail-row"><span class="detail-label">Jatuh Tempo</span><span>${selectedNasabah.jatuh_tempo}</span></div>
      <div class="detail-row"><span class="detail-label">Status</span><span>${selectedNasabah.status}</span></div>
      <div class="detail-row"><span class="detail-label">Last Follow Up</span><span>${selectedNasabah.last_followup || '-'}</span></div>
    `;
    document.getElementById('detailModal').classList.add('active');
  } catch (err) {
    showToast('Gagal memuat detail');
  }
}

function closeModal() {
  document.getElementById('detailModal').classList.remove('active');
  selectedNasabah = null;
}

// Simpan template
function saveTemplate() {
  templatePesan = document.getElementById('templateMsg').value;
  localStorage.setItem('waTemplate', templatePesan);
}

// Kirim WhatsApp
function sendWhatsApp() {
  if (!selectedNasabah) return;
  const msg = templatePesan
    .replace(/{nama}/g, selectedNasabah.nama)
    .replace(/{no_kontrak}/g, selectedNasabah.no_kontrak)
    .replace(/{jatuh_tempo}/g, selectedNasabah.jatuh_tempo);
  const encoded = encodeURIComponent(msg);
  const url = `https://wa.me/${selectedNasabah.no_hp}?text=${encoded}`;
  pendingNasabah = selectedNasabah;
  window.open(url, '_blank');
}

// Konfirmasi pengiriman
async function confirmSent(success) {
  document.getElementById('confirmPopup').classList.remove('active');
  if (success && pendingNasabah) {
    try {
      await fetch('/api/data/' + pendingNasabah.id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'Sudah',
          last_followup: new Date().toISOString()
        })
      });
      showToast('Status berhasil diperbarui ✅');
      fetchData();
    } catch (err) {
      showToast('Gagal update status');
    }
  }
  pendingNasabah = null;
}

// Upload PDF
async function uploadPDF(input) {
  const file = input.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('file', file);
  showToast('Mengimpor PDF...');
  try {
    const res = await fetch('/api/upload', { method: 'POST', body: formData });
    const result = await res.json();
    if (result.success) {
      showToast(`Import selesai: ${result.inserted} baru, ${result.updated} diperbarui, ${result.errors} gagal.`);
    } else {
      showToast('Gagal: ' + (result.error || 'Format PDF tidak didukung'));
    }
    fetchData();
  } catch (err) {
    showToast('Gagal mengimpor PDF. Pastikan PDF berisi teks, bukan gambar.');
  }
  input.value = '';
}

// Export PDF
function exportPDF() {
  window.location.href = '/api/export/pdf';
}

// Backup JSON
function backupData() {
  window.location.href = '/api/backup';
}

// Restore JSON
async function restoreData(input) {
  const file = input.files[0];
  if (!file) return;
  if (!confirm('Yakin ingin merestore data? Data saat ini akan diganti.')) return;
  const formData = new FormData();
  formData.append('file', file);
  try {
    const res = await fetch('/api/restore', { method: 'POST', body: formData });
    const result = await res.json();
    if (result.success) {
      showToast(result.message);
      fetchData();
    } else {
      showToast('Gagal restore: ' + result.error);
    }
  } catch (err) {
    showToast('Gagal restore');
  }
  input.value = '';
}

// Toast notification
function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3000);
}

// Initial render
applyFiltersAndSearch();
updateStats();
