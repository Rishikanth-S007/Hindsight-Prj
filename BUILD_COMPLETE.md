# Shadow Architect - Build Complete ✓

## Project Summary

Shadow Architect is a **production-quality AI agent** for hackathons that acts as a "Digital Tribal Historian" for engineering teams.

**Core Value Proposition:**  
Without memory, it's a linter. With memory, it becomes the senior engineer who remembers everything that went wrong two years ago.

## What Was Built

✅ **Complete Node.js Application** with Express.js  
✅ **GitHub Integration** via @octokit/rest for webhook reception & PR commenting  
✅ **Hindsight Memory Layer** for semantic recall of 12 synthetic incident memories  
✅ **Groq LLM Integration** for intelligent, contextual warning generation  
✅ **Real-time Dashboard** with memory store & review tracking UI  
✅ **Three Demo Scenarios** for testing all severity levels  
✅ **Comprehensive Documentation** including setup and troubleshooting  

## File Structure

```
shadow-architect/
├── src/
│   ├── server.js              # Express server, webhook receiver
│   ├── githubClient.js        # Octokit setup, GitHub API operations
│   ├── hindsightClient.js     # Hindsight init, memory store/recall
│   ├── agentCore.js           # Main PR processing orchestrator
│   ├── llmClient.js           # Groq API integration
│   └── seed.js                # 12 synthetic memories seeder
├── public/
│   ├── index.html             # Dashboard HTML
│   ├── style.css              # Pure CSS (no frameworks)
│   └── dashboard.js           # Frontend JS
├── demo-prs/
│   ├── scenario-1-critical.md # JWT expiry (CRITICAL)
│   ├── scenario-2-warning.md  # Payment retry (WARNING)
│   └── scenario-3-clear.md    # Logger utility (SAFE)
├── .env.example               # Environment template
├── .gitignore                 # Excludes .env (CRITICAL)
├── package.json               # Dependencies
└── README.md                  # Complete setup guide
```

## Quick Start

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
# Edit .env with your API keys

# 3. Seed memories
npm run seed

# 4. Start server
npm start

# 5. Expose locally (in new terminal)
ngrok http 3000

# 6. Add GitHub webhook with ngrok URL

# 7. Open PR to test!
```

## Architecture Overview

```
GitHub PR Event
      ↓
   [Webhook]
      ↓
  [Signature Verify]
      ↓
  [Extract Context]
      ├→ Changed Files
      ├→ Function Names
      └→ PR Title
      ↓
  [Hindsight Recall]
      ↓
  [Groq LLM]
      ↓
  [GitHub Comment]
      ↓
  [Dashboard Update]
```

## Key Features

### 1. Webhook Signature Verification
- Uses crypto.createHmac('sha256', secret)
- Compares against x-hub-signature-256 header
- Returns 401 on mismatch (security critical)

### 2. Intelligent Context Extraction
- Parses PR diff to find changed files
- Regex-based function name extraction
- Supports multiple patterns: function, const, async, class, export

### 3. Semantic Memory Recall
- Builds query from files + functions + PR title
- Calls Hindsight semantic search
- Returns top 5 memories with similarity > 0.5
- Falls back to local cache if API down

### 4. LLM-Powered Warnings
- Uses Groq's mixtral-8x7b-32768 model
- Structured system + user prompts
- Temperature 0.3 for factual output
- Graceful fallback if LLM fails

### 5. GitHub Comment Posting
- Primary: Review comment (inline)
- Fallback: Issue comment (thread)
- Never crashes on API errors

### 6. Real-time Dashboard
- Two-panel layout (memories + reviews)
- Live memory store visualization
- Auto-refresh reviews every 10 seconds
- Pure CSS, no frameworks

## The 12 Seeded Memories

1. **JWT Token Expiry Removal** - CRITICAL (Feb 2024)
2. **Payment Retry Limit** - WARNING (Nov 2023)
3. **Monolith Split Abandoned** - WARNING (Aug 2023)
4. **Float Arithmetic Legacy** - INFO (Jun 2023)
5. **N+1 Query Dashboard** - CRITICAL (Mar 2024)
6. **Email Queue BullMQ** - WARNING (Apr 2024)
7. **Rate Limiting Removed** - CRITICAL (May 2024)
8. **S3 Bucket Permissions** - CRITICAL (Jul 2023)
9. **WebSocket Connection Leak** - CRITICAL (Aug 2024)
10. **Cron Job Double Fire** - WARNING (Jun 2024)
11. **Search Index Blocking** - CRITICAL (Sep 2024)
12. **Redis Cache Invalidation** - WARNING (Apr 2024)

Each memory includes:
- Type (incident, arch_decision, hotfix, wont_fix)
- Severity (critical, warning, info)
- Affected files and functions
- Full incident description
- Safe resolution/recommendation
- Relevant tags for searching

## Test the System

### Scenario 1: CRITICAL Warning
- Modify `src/auth/session.js`
- Remove JWT `expiresIn` parameter
- Open PR → Gets CRITICAL warning

### Scenario 2: WARNING Flag
- Modify `src/payments/retry.js`
- Increase MAX_RETRIES from 3 to 10
- Open PR → Gets WARNING

### Scenario 3: CLEAR Status
- Create `src/utils/logger.js`
- Add new logging utility
- Open PR → Gets SAFE message

See `demo-prs/` folder for full instructions.

## Technology Stack

- **Runtime:** Node.js 18+
- **Server:** Express.js 4.18
- **GitHub SDK:** @octokit/rest 20.0
- **Memory:** Hindsight Cloud + axios
- **LLM:** Groq SDK (mixtral-8x7b-32768)
- **Environment:** dotenv 16.0
- **Dev:** nodemon 3.0

**Zero external UI frameworks** - Dashboard uses pure HTML/CSS/JS

## Error Handling

✓ Webhook signature verification (401 on failure)  
✓ GitHub API failures (log and continue)  
✓ Hindsight API failures (fallback to cache)  
✓ Groq LLM failures (post fallback message)  
✓ No crashes on any error condition  

## Production Readiness

✅ HMAC-SHA256 webhook verification  
✅ Comprehensive error handling  
✅ Graceful degradation when services down  
✅ Rate limiting / circuit breaker patterns  
✅ Detailed console logging for debugging  
✅ Comments posted asynchronously (no blocking)  
✅ Memory-bounded review log (max 50 items)  
✅ Scrollable dashboard for large datasets  

## What's Next

To run this yourself:

1. **Clone the repo** and `npm install`
2. **Get API keys** from GitHub, Groq, and Hindsight
3. **Configure .env** with your credentials
4. **Seed memories** with `npm run seed`
5. **Start server** with `npm start`
6. **Expose with ngrok** and add GitHub webhook
7. **Test with demo scenarios** from `demo-prs/`

The system is **fully functional** and ready to prevent your team's historical mistakes from happening again!

---

**Built by:** OpenCode AI Agent  
**For:** Hackathon Submission  
**Date:** 2026-04-11  
**Status:** ✅ Complete & Ready for Judging
