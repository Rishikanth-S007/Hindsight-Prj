// Shadow Architect Dashboard - Frontend JavaScript

// ============================================================================
// STATE & CONFIG
// ============================================================================

let memories = [];
let reviews = [];
let filteredMemories = [];

const REFRESH_INTERVAL = 10000; // 10 seconds for reviews

// ============================================================================
// INITIALIZATION
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
  console.log('[DASHBOARD] Initializing...');

  // Load initial data
  loadMemories();
  loadReviews();

  // Setup event listeners
  document.getElementById('memorySearch').addEventListener('input', filterMemories);

  // Auto-refresh reviews every 10 seconds
  setInterval(loadReviews, REFRESH_INTERVAL);

  console.log('[DASHBOARD] Ready');
});

// ============================================================================
// LOAD MEMORIES
// ============================================================================

async function loadMemories() {
  try {
    console.log('[DASHBOARD] Fetching memories...');

    const response = await fetch('/api/memories');
    memories = await response.json();

    console.log(`[DASHBOARD] Loaded ${memories.length} memories`);

    // Apply search filter if active
    const searchTerm = document.getElementById('memorySearch').value;
    if (searchTerm) {
      filterMemories();
    } else {
      filteredMemories = memories;
      renderMemories(filteredMemories);
    }
  } catch (err) {
    console.error('[DASHBOARD] Error loading memories:', err);
    showError('memoriesContainer', 'Failed to load memories');
  }
}

// ============================================================================
// LOAD REVIEWS
// ============================================================================

async function loadReviews() {
  try {
    console.log('[DASHBOARD] Fetching reviews...');

    const response = await fetch('/api/reviews');
    reviews = await response.json();

    console.log(`[DASHBOARD] Loaded ${reviews.length} reviews`);

    renderReviews(reviews);
  } catch (err) {
    console.error('[DASHBOARD] Error loading reviews:', err);
    showError('reviewsContainer', 'Failed to load reviews');
  }
}

// ============================================================================
// FILTER MEMORIES
// ============================================================================

function filterMemories() {
  const searchTerm = document.getElementById('memorySearch').value.toLowerCase();

  if (!searchTerm) {
    filteredMemories = memories;
  } else {
    filteredMemories = memories.filter(memory => {
      const files = (memory.files || []).join(' ').toLowerCase();
      const title = (memory.title || '').toLowerCase();
      const description = (memory.description || '').toLowerCase();

      return files.includes(searchTerm) || title.includes(searchTerm) || description.includes(searchTerm);
    });
  }

  renderMemories(filteredMemories);
}

// ============================================================================
// RENDER MEMORIES
// ============================================================================

function renderMemories(memoriesToRender) {
  const container = document.getElementById('memoriesContainer');

  if (!memoriesToRender || memoriesToRender.length === 0) {
    container.innerHTML = '<div class="empty-state"><p>No memories found</p></div>';
    return;
  }

  container.innerHTML = memoriesToRender.map(memory => createMemoryCard(memory)).join('');
}

function createMemoryCard(memory) {
  const severity = (memory.severity || 'info').toLowerCase();
  const type = (memory.type || 'unknown').toLowerCase();

  const filesHtml = memory.files && memory.files.length > 0
    ? memory.files.map(f => `<code style="background:var(--bg-primary);padding:2px 4px;border-radius:3px;font-size:0.8rem;margin-right:4px;">${escapeHtml(f)}</code>`).join('')
    : '';

  return `
    <div class="memory-card ${severity}">
      <div class="memory-title">${escapeHtml(memory.title)}</div>
      
      <div class="badges">
        <span class="badge badge-type">${escapeHtml(type)}</span>
        <span class="badge badge-severity ${severity}">${escapeHtml(severity)}</span>
      </div>

      ${
        filesHtml
          ? `<div class="memory-files" style="margin-top: 8px; margin-bottom: 8px;">
              ${filesHtml}
            </div>`
          : ''
      }

      <div class="memory-date">📅 ${formatDate(memory.date)}</div>
    </div>
  `;
}

// ============================================================================
// RENDER REVIEWS
// ============================================================================

function renderReviews(reviewsToRender) {
  const container = document.getElementById('reviewsContainer');

  if (!reviewsToRender || reviewsToRender.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <p>No reviews yet</p>
        <p class="empty-hint">Open a PR on your connected repository to trigger analysis</p>
      </div>
    `;
    return;
  }

  container.innerHTML = reviewsToRender.map(review => createReviewCard(review)).join('');
}

function createReviewCard(review) {
  const severity = (review.severity || 'clear').toLowerCase();
  const statusIcon = review.commentPosted ? '✓' : '⚠';
  const directivesTriggered = review.directivesTriggered || 0;
  const hindsightSource = review.hindsightSource || 'unknown';
  const memoryTitles = review.memoryTitles || [];

  return `
    <div class="review-card ${severity}">
      <div class="review-header">
        <div>
          <div class="review-pr">#${review.prNumber} — ${escapeHtml(review.prTitle)}</div>
          <div class="review-author">by ${escapeHtml(review.prAuthor)}</div>
        </div>
      </div>

      <div class="review-meta">
        <span>
          <strong>Severity:</strong>
          <span class="badge badge-severity ${severity}">${escapeHtml(severity)}</span>
        </span>
        <span>
          <strong>Memories:</strong> ${review.memoriesFound || 0}
        </span>
        ${directivesTriggered > 0 ? `<span><strong>⚠️ Directives:</strong> ${directivesTriggered}</span>` : ''}
        <span>
          ${statusIcon} ${review.commentPosted ? 'Posted' : 'Skipped'}
        </span>
      </div>

      ${memoryTitles.length > 0 ? `
      <div class="review-citations" style="margin: 10px 0; padding: 8px; background: rgba(0,0,0,0.1); border-radius: 4px; font-size: 0.85rem;">
        <strong style="color:var(--text-primary);display:block;margin-bottom:4px;">Memory Citations:</strong>
        <ul style="margin: 0; padding-left: 20px; color: var(--text-secondary);">
          ${memoryTitles.map(t => `<li>${escapeHtml(t)}</li>`).join('')}
        </ul>
      </div>
      ` : ''}

      <div class="review-footer">
        <div class="review-timestamp">🕐 ${formatDateTime(review.timestamp)}</div>
        <div class="review-source" title="Hindsight Reflection Source">
          🔍 Hindsight: <span class="source-label">${hindsightSource === 'reflect_api' ? '✓ reflect()' : '⚡ fallback'}</span>
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function formatDate(dateString) {
  if (!dateString) return 'Unknown';

  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatDateTime(dateString) {
  if (!dateString) return 'Unknown';

  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function escapeHtml(text) {
  if (!text) return '';

  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function showError(containerId, message) {
  const container = document.getElementById(containerId);
  container.innerHTML = `<div class="empty-state"><p>Error: ${message}</p></div>`;
}
