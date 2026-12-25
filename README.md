# myGeoChallenge 🌍

A free browser-based geography quiz game with 4 game modes, real-time multiplayer Versus, global leaderboards, and 35 unique rank titles. Play at **[mygeochallenge.com](https://mygeochallenge.com)** — no download or sign-up required.

---

## Play Online

👉 **[mygeochallenge.com](https://mygeochallenge.com)**

The game runs entirely in your browser. Guest play is available with no account needed.

---

## Game Modes

### 🧳 Suitcase Shuffle
Bags roll down the carousel — each one belongs to a different country. Match the correct flag to the right suitcase before time runs out. Flags are progressively unlocked as you answer correctly.

### 🗺️ Map Mayhem
A country silhouette appears on screen — identify it from the options given. Tests your visual recognition of country shapes from all continents.

### 🏙️ City Blitz
A city name flashes on screen — click it on the interactive world map. The faster you click, the bigger your speed bonus. Cities range from major capitals to lesser-known hidden gems, with difficulty unlocking progressively.

### 🏛️ Landmark Loco
Famous monuments and world wonders flash on screen. Identify the landmark and its country — from the Eiffel Tower to Angkor Wat.

---

## Features

- **World Tour Campaign** — Play all 4 modes back-to-back for a combined score and final rank reveal
- **Real-Time Versus** — Challenge friends or join public rooms with up to 10 players
- **Practice Tour** — Study by continent and difficulty at your own pace
- **Global Leaderboards** — High scores tracked per mode and overall
- **35 Rank Titles** — Progress from "Agoraphobic" to globe-trotting legend
- **Bilingual** — Full English and Spanish support, switchable at any time
- **Friend System** — Add friends, see their status, send match invitations
- **Profile & Stats** — Track play count, averages, and high scores per mode

---

## Scoring

- Each correct answer earns base points
- **Speed Bonus** — Answer quickly for extra points
- **Streak Bonus** — Consecutive correct answers multiply rewards
- Scores are saved to global leaderboards when signed in

---

## Tech Stack

- Vanilla HTML / CSS / JavaScript (no frameworks)
- [Supabase](https://supabase.com) — Auth, database, real-time, and file storage
- Hosted on GitHub Pages with custom domain via Namecheap
- Google AdSense monetization (pending approval)

---

## Structure

```
/
├── index.html              # Landing page (mygeochallenge.com)
├── play/index.html         # The game
├── learn/, how-to-play/    # Content pages
├── stats/                  # Private admin dashboard
├── css/style.css
├── js/
│   ├── sb.js               # Supabase client, auth, profile data
│   ├── flags.js            # Mode 1 — Suitcase Shuffle
│   ├── shapes.js           # Mode 2 — Map Mayhem
│   ├── modes/mapgame-*.js  # Modes 3 and 4 — City Blitz, Landmark Loco
│   ├── globequiz.js        # GlobeQuiz (daily 3D globe, solo and versus)
│   ├── vs.js               # 1v1 versus
│   ├── lobby.js            # Group rooms (up to 10 players)
│   ├── spectate.js         # Live spectating
│   ├── i18n.js             # EN/ES translations
│   └── core/, menu/, profile/, social/
├── supabase/
│   ├── functions/          # Edge Functions (Deno)
│   └── migrations/         # Database schema changes (RLS, RPCs)
└── images/, sfx/, fonts/
```

---

## License

© 2026 myGeoChallenge — All rights reserved.
