<div align="center">

# ⚔️ Shadow Architect

**Digital Tribal Historian — AI Memory for Engineering Teams**

[![Node.js](https://img.shields.io/badge/Node.js-18.x-green.svg)](https://nodejs.org/)
[![Hindsight API](https://img.shields.io/badge/Powered_by-Hindsight-blue.svg)](https://vectorize.io/)
[![Groq](https://img.shields.io/badge/LLM-Groq_Llama_3.3-orange.svg)](https://groq.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

</div>

---

## 🛑 The Problem
Engineering teams constantly repeat historical mistakes because institutional memory is siloed. Post-mortem reports, Slack threads, and architectural decisions are quickly forgotten. When a new developer accidentally removes a critical rate limiter or modifies a fragile payment retry loop, standard linters won't catch it—but the team's history knows it's a disaster waiting to happen.

## 💡 The Solution
**Shadow Architect** is an automated PR reviewer that acts as your team's "Digital Tribal Historian." It doesn't just look for syntax errors; it uses **Hindsight's Agentic Reasoning** to cross-reference every Pull Request against past incidents, hotfixes, and architectural decisions, warning developers *before* they merge a historical mistake.

---

## 🏆 Why This Project Stands Out (The "Secret Sauce")

This isn't just a simple RAG (Retrieval-Augmented Generation) wrapper. Shadow Architect leverages Hindsight's powerful `reflect()` API to perform true **Agentic Reasoning**:

*   **🧠 Disposition-Driven Reviews:** The agent has a defined personality. With *High Skepticism* and *High Literalism*, it strictly guards critical paths (auth, payments) without being swayed by standard developer comments.
*   **🛡️ Enforceable Directives:** We injected hard rules (e.g., *"Never remove or weaken authentication mechanisms"*). These aren't just LLM prompts; they are strict directives evaluated by Hindsight before the LLM even sees the data.
*   **📑 Memory Citations:** Every PR warning includes a `Based_On` citation, linking the exact historical incident and directive that triggered the warning. Explainable AI, not a black box.
*   **🛟 Graceful Degradation:** If the Hindsight API is unavailable, the system seamlessly falls back to a custom local relevance-scoring algorithm, ensuring CI/CD pipelines are never blocked.
*   **⚡ Smart Diff Optimization:** Automatically isolates the *Top 3 most impactful files* and trims context bloat, ensuring the LLM context window is hyper-focused and hallucination-free.

---

## ⚙️ Tech Stack

*   **Backend:** Node.js, Express
*   **Memory & Agentic Reasoning:** [Hindsight API (Vectorize)](https://vectorize.io/)
*   **LLM Provider:** [Groq](https://groq.com/) (Llama-3.3-70b-versatile for lightning-fast, deterministic outputs)
*   **Version Control:** GitHub Webhooks & REST API
*   **Dashboard:** Vanilla HTML/CSS/JS with real-time UI updates

---

## 🚀 Quick Start Guide

### 1. Prerequisites
*   Node.js (v18+)
*   A [GitHub Personal Access Token](https://github.com/settings/tokens) (repo scope)
*   A [Groq API Key](https://console.groq.com/keys)
*   A [Hindsight API Key & Bank ID](https://vectorize.io/)
*   [Ngrok](https://ngrok.com/) (to expose your local server to GitHub webhooks)

### 2. Installation
```bash
# Clone the repository
git clone https://github.com/Rishikanth-S007/Hindsight-Prj.git
cd Hindsight-Prj

# Install dependencies
npm install

# Copy environment variables
cp .env.example .env
```
*Edit the `.env` file with your actual keys and GitHub repository details.*

### 3. Seed the Memory Bank
Before the agent can reason, it needs history. We provide a script to seed 12 synthetic historical incidents (e.g., memory leaks, DDoS vulnerabilities, stripe payment issues) into your Hindsight Bank.
```bash
npm run seed
```

### 4. Start the Application
Start the Express server and the interactive dashboard:
```bash
npm start
```
*   **Dashboard:** `http://localhost:3000`
*   **Webhook Endpoint:** `http://localhost:3000/webhook`

### 5. Connect GitHub Webhooks
1. Run `ngrok http 3000`
2. Go to your GitHub Repository -> **Settings** -> **Webhooks** -> **Add webhook**
3. Payload URL: `https://<your-ngrok-url>.ngrok-free.app/webhook`
4. Content type: `application/json`
5. Secret: The `GITHUB_WEBHOOK_SECRET` you set in `.env`
6. Events: Let me select individual events -> **Pull requests** (check this only)

---

## 🎬 Demo Scenario for Judges

Want to see the agentic reasoning in action? Try this:

1.  **The Setup:** Open the dashboard at `localhost:3000` to see the "Memory Bank".
2.  **The Trigger:** Create a Pull Request in your connected repo that removes token expiry logic (e.g., `remove validateTokenExpiry check` in `auth/session.js`).
3.  **The Magic:** 
    *   Shadow Architect instantly catches the webhook.
    *   Hindsight's `reflect()` API identifies that this violates the hard directive *"Never remove or weaken authentication mechanisms"*.
    *   It cross-references **Incident #41** (where a similar change caused a 4-hour production memory leak).
    *   It posts a highly detailed, cited warning comment directly on the GitHub PR.
4.  **The Trace:** Look at the Dashboard's **Agentic Reviews** panel to see the exact Directives triggered and the reasoning source.

*Alternatively, run the standalone terminal demo without needing GitHub:*
```bash
node demo-reflect-vs-recall.js
```
This script explicitly outputs the difference between a standard RAG `recall()` and our advanced `reflect()` implementation.

---

## 📂 Project Structure

```text
├── src/
│   ├── agentCore.js         # Main orchestrator (PR logic, webhook handler)
│   ├── hindsightClient.js   # Hindsight API integration (reflect & recall)
│   ├── llmClient.js         # Groq integration & prompt engineering
│   ├── githubClient.js      # GitHub REST API wrappers
│   ├── server.js            # Express server & Dashboard API
│   └── seed.js              # Synthetic memory generation
├── public/                  # Dashboard UI (HTML/CSS/JS)
├── data/                    # Local JSON persistence for fallback/reviews
└── demo-reflect-vs-recall.js# Hackathon judging demo script
```

---
*Built with ❤️ for the Hackathon by Rishikanth*