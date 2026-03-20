# SubLens — Deploy to Vercel

## One-time setup (takes ~2 minutes)

### 1. Install Vercel CLI
```bash
npm install -g vercel
```

### 2. Deploy
```bash
cd sublens-vercel
vercel
```

Follow the prompts:
- "Set up and deploy?" → Y
- "Which scope?" → your account
- "Link to existing project?" → N
- "Project name?" → sublens (or anything you like)
- "In which directory is your code?" → ./  (just press Enter)
- "Want to override settings?" → N

Vercel will give you a URL like: `https://sublens-abc123.vercel.app`

### 3. Done
Open that URL in your browser. Paste a YouTube URL, add your Anthropic API key, click Translate.

---

## How it works

| File | What it does |
|---|---|
| `public/index.html` | The frontend UI |
| `api/captions.js` | Serverless function — fetches YouTube captions server-side (no CORS issues) |
| `vercel.json` | Routes `/api/*` to the function, everything else to the frontend |

The key insight: the browser calls `/api/captions` (same origin — no CORS), 
and the Vercel function fetches YouTube on the server where there are no CORS restrictions.

---

## Redeploying after changes
```bash
vercel --prod
```
