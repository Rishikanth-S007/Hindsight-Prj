# Shadow Architect - Hindsight Hackathon Winning Strategy

## Current Problem
- Just using `recall()` (simple retrieval)
- Only shows keyword matches, not intelligent reasoning
- LLM is doing the real work, Hindsight is just a data store

## Winning Approach: Use `reflect()`

### What Changes
Instead of:
```
PR Files → hindsightClient.recall() → returns 5 memories → LLM writes warning
```

Do this:
```
PR Files → hindsightClient.reflect() → Hindsight agentic loop:
  1. Recalls relevant incidents
  2. Consolidates observations about team patterns
  3. Applies disposition (skeptical, literal code reviewer)
  4. Enforces directives (hard rules like "Never remove auth checks")
  5. Returns reasoned judgment WITH CITATIONS
```

### Key Features to Showcase

1. **Disposition-Driven Code Review**
   - Skeptical disposition → Questions every auth/payment change
   - Literal disposition → Reads code exactly as written
   - Low empathy → Direct warnings, no sugar-coating
   - Result: Consistent, personality-driven reviews

2. **Observations Consolidation**
   - Hindsight notices patterns: "This team removes rate limiting every 6 months"
   - Synthesizes into observation: "Team has history of over-trusting production"
   - Uses this to predict risk on new PRs

3. **Directives as Hard Rules**
   - Directive 1: "Never remove authentication"
   - Directive 2: "Payment changes require secondary review"
   - Directive 3: "Production config changes forbidden in PRs"
   - These MUST be followed, not suggestions

4. **Mental Models for Common Patterns**
   - Mental Model: "Safe payment updates"
   - Mental Model: "Rate limiter best practices"
   - Mental Model: "Auth patterns that are known risky"
   - Reflect checks these FIRST before raw facts

5. **Citations & Explainability**
   - "This memory changed the decision: Stripe incident #2023-11"
   - "Based on your team's 3 instances of removing rate limiting"
   - "Blocked by directive: 'Production changes forbidden in PRs'"
   - Judges see Hindsight's reasoning, not just LLM output

## Implementation Priority

1. ✅ Fix Hindsight integration (use proper Retain/Reflect APIs)
2. ✅ Create meaningful memories with tags for graph traversal
3. ✅ Set up disposition traits (Skepticism: 5, Literalism: 5, Empathy: 1)
4. ✅ Implement directives that actually block PRs
5. ✅ Use mental models for common scenarios
6. ✅ Display Hindsight citations in PR comments
7. ✅ Show Hindsight agentic loop trace in dashboard

## Demo Showcase

"Shadow Architect uses Hindsight's `reflect()` to:
- NOT just match keywords (traditional RAG fails here)
- Autonomously reason about code risk
- Synthesize team behavior patterns
- Apply consistent code review personality
- Cite which memories influenced each decision

This is why Hindsight wins: It's an agentic memory system, not a retrieval database."

