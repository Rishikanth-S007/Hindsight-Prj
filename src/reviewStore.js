// Shadow Architect - review store
// Keeps the last 20 PR reviews in memory and mirrors them to data/reviews.json
// with atomic writes. A corrupt file is moved aside, never silently overwritten.

const { config } = require('./config');
const { writeJsonAtomic, readJson, quarantine } = require('./jsonFile');

const MAX_REVIEWS = 20;
let reviews = null;

function load() {
  const file = config.paths.reviewsFile;
  const result = readJson(file);
  if (result.status === 'ok' && Array.isArray(result.data)) return result.data.slice(0, MAX_REVIEWS);
  if (result.status === 'missing') return [];
  try {
    const moved = quarantine(file);
    console.warn(`[REVIEWS] reviews.json was unreadable; kept a copy at ${moved}`);
  } catch (err) {
    console.warn('[REVIEWS] reviews.json was unreadable and could not be moved:', err.message);
  }
  return [];
}

function getReviews() {
  if (reviews === null) reviews = load();
  return reviews;
}

function addReview(review) {
  reviews = [review, ...getReviews()].slice(0, MAX_REVIEWS);
  try {
    writeJsonAtomic(config.paths.reviewsFile, reviews);
  } catch (err) {
    console.warn('[REVIEWS] Could not save reviews to disk:', err.message);
  }
  console.log(`[REVIEWS] Logged ${review.status || 'ok'} review for PR #${review.prNumber}`);
}

// Test helper: drop the in-memory copy so the next read goes back to disk.
function _reset() {
  reviews = null;
}

module.exports = { getReviews, addReview, _reset };
