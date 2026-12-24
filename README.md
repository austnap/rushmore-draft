# Mount Rushmore Games

Live at **https://rushmore.austin-napierski.com**

Friends sign in with Google, join a lobby, snake-draft their Mount Rushmore, then rank each other's picks. Results feed an all-time leaderboard that includes the original 11 rounds.

## How a game works

1. Anyone signed in taps **Host a game**, picks a topic (or **Surprise me**), the number of picks and an optional pick clock.
2. They send the lobby link. Friends tap **Join the draft**. The host can also add someone without an account and pick for them.
3. The host taps **Start**. The order is shuffled and snakes back and forth each round.
4. Only the drafter on the clock can pick. Their phone buzzes and the tab title changes when it's their turn. Duplicate picks are blocked.
5. When the last pick is in, every drafter ranks the other mountains from best to worst. Ballots stay secret.
6. The host taps **Reveal**. Rankings are scored with Borda points: with 5 teams ranked, 1st gets 5 points and last gets 1. Ties go to whoever has more first-place votes.
7. The results go into **Past games** and the **Leaderboard**, along with every ballot.

## Letting Claude call the ranking

After the draft, the host can skip the ballots:

1. Tap **Copy the drafts for Claude** and paste it into a chat with Claude.
2. Paste Claude's whole answer back into the box and tap **Read the ranking**.
3. Fix the order with the arrows if needed, then tap **Make this the final ranking** twice.

Claude's write-up is saved with the game and shows on its results and past-game pages. The admin can also add or replace Claude's verdict on any past game from that game's **Admin tools**, which updates its finishing order and the leaderboard.

## Showing it on a TV

Your phone stays your controller: join, pick and run host tools there. Put the game on the TV from a second device (a laptop, iPad or Apple TV browser) by opening:

**https://rushmore.austin-napierski.com/#tv**

- No sign-in needed on the TV device.
- It follows whichever game is live and switches to the next one on its own.
- Everyone's picks are on one screen at once, sized to the display, with no scrolling.
- The lobby shows a big QR code so people can join from their phones.
- It keeps the screen awake where the browser allows it.

To pin the TV to one game, use the **Show on TV** button on that game's page.

## One-time setup

### 1. Point the subdomain at GitHub

At the company that manages `austin-napierski.com` (GoDaddy, Namecheap, Squarespace, Cloudflare or another), add a DNS record:

| Type  | Name / Host | Value / Points to   |
|-------|-------------|---------------------|
| CNAME | `rushmore`  | `austnap.github.io` |

If you use Cloudflare, set the record to **DNS only** (grey cloud).

### 2. Turn on the custom domain in GitHub

The `CNAME` file in this repo already names the domain. In the repo, open **Settings > Pages**. The custom domain should show `rushmore.austin-napierski.com`. Once the DNS check passes (minutes to a few hours), tick **Enforce HTTPS**.

### 3. Turn on Google sign-in in Firebase

1. In the Firebase console, open **Security > Authentication** (or **Build > Authentication**) and click **Get started**.
2. On the **Sign-in method** tab, choose **Google**, switch it on, pick your support email and click **Save**.
3. On the **Settings** tab, open **Authorized domains** and add `rushmore.austin-napierski.com`. Add `austnap.github.io` too so the old address still works.

### 4. Publish the new database rules

In **Firestore > Rules**, replace everything with the contents of `firestore.rules` and click **Publish**.

### 5. Claim admin

Open the site, sign in, choose your name, then go to your profile and tap **Claim admin**. Do this before anyone else. It can only be claimed once. The admin can delete any game or past result.

## Files

- `index.html`: page layout and styles
- `app.js`: sign-in, lobbies, drafting, voting, results, leaderboard
- `logic.js`: snake order, vote scoring and stats (no Firebase)
- `past-rounds.js`: the original 11 rounds
- `firestore.rules`: who can read and write what
- `config.js`: Firebase project settings (safe to publish)
- `CNAME`: the custom domain for GitHub Pages
- `test/logic.test.mjs`: run `node test/logic.test.mjs` to check the game logic

## What the rules allow

- Anyone can view games, results, profiles and the leaderboard.
- Signed-in people can host games, join lobbies and edit only their own profile.
- A drafter can only add one pick, for themselves, on their own turn.
- Ballots are hidden until the host reveals results. You can only cast your own.
- The host runs their own game. The admin can manage everything.
