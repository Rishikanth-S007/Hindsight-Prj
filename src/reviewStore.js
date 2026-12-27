// Shadow Architect - review store
// Keeps the last 20 PR reviews in memory and mirrors them to data/reviews.json.
// Lives in its own module so agentCore no longer has to import server.js.

const fs = require('fs');
const path = require('path');
const { config } = require('./config');

const MAX_REVIEWS = 20;
let reviews = null;

function load() {
  try {
    if (fs.existsSync(config.paths.reviewsFile)) {
      const parsed = JSON.parse(fs.readFileSync(config.paths.reviewsFile, 'utf8'));
      if (Array.isArray(parsed)) return parsed.slice(0, MAX_REVIEWS);
    }
  } catch (err) {
    console.warn('[REVIEWS] Could not read reviews from disk:', err.message);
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
    fs.mkdirSync(path.dirname(config.paths.reviewsFile), { recursive: true });
    fs.writeFileSync(config.paths.reviewsFile, JSON.stringify(reviews, null, 2));
  } catch (err) {
    console.warn('[REVIEWS] Could not save reviews to disk:', err.message);
  }
  console.log(`[REVIEWS] Logged review for PR #${review.prNumber}`);
}

// Test helper: drop the in-memory copy so the next read goes back to disk.
function _reset() {
  reviews = null;
}

module.exports = { getReviews, addReview, _reset };
