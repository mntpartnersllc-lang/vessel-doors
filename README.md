# Vessel Doors

A door-to-door map for the Vessel team. Each knocked house gets a colored pin. Tap a pin to see its notes, history and follow-up date. Everyone on the team sees the same map live.

## What it does

- **Map:** pins colored by status (No Answer, Not Interested, Callback, Appt Set, Sold, Do Not Knock). Shows your live GPS dot and has a Street/Satellite toggle.
- **Log a door:** tap **+**, center the pin on the house, then tap **Drop pin here**. The address fills in automatically and you can edit it. If a door within 12 m is already logged, the app opens that one instead, so nobody double-knocks.
- **Door card:** status, homeowner, phone (with a Call button), email, follow-up date/time, a note for each visit, and the full history showing who knocked, when, and what happened.
- **Doors tab:** a Follow-ups list (overdue ones in red, with a badge count for today), Recent, Mine, and search by address, name or phone.
- **Scoreboard:** knocks, callbacks, appointments, sold and appointment % per rep, for today, 7 days or 30 days.
- **Filter:** show or hide statuses, everyone's doors or only mine, and doors updated in the last day, 7 days or 30 days.
- **Permissions:** only emails on your team list can see anything. Only admins can delete a door.

A "knock" is counted each time someone saves a door that is new, changes its status, or adds a note.

---

## One-time setup (about 30–45 min, laptop recommended)

### 1. Supabase (the shared database), free tier
1. Go to supabase.com and sign up. Create a **New project** named `vessel-doors` and set a database password (save it). For the region, pick **US East** or **Central**.
2. Wait about 2 minutes for it to finish building.
3. Open **SQL Editor**, then **New query**.
4. Open `schema.sql` from this folder. **Edit the 4 team rows near the top** with each guy's real email and name, and set `is_admin` to true for you. Paste the whole file and click **Run**. It should say "Success".
5. Go to **Authentication → Users → Add user → Create new user**. Invite each of the 4 emails (**Send invitation**). Nobody has a password: sign-in is by an emailed link.
6. Go to **Authentication → Sign In / Providers**. Turn **off** "Allow new users to sign up", so strangers can't create accounts.
7. Go to **Project Settings → API** and copy the **Project URL** and the **anon public** key.

### 2. Put the keys in the app
Open `config.js` and paste in the two values:
```js
SUPABASE_URL: "https://xxxx.supabase.co",
SUPABASE_ANON_KEY: "eyJ...",
```
The anon key is meant to be public. The security rules in `schema.sql` are what protect the data. **Never** paste the `service_role` key here.

### 3. Host it (GitHub Pages, free)
1. Create a new GitHub repo named `vessel-doors`. If you want a private repo with Pages, check whether that's included on your GitHub plan. A free account needs the repo set to Public for Pages to work. A public repo is OK, because the data lives in Supabase and not in the code.
2. Upload every file in this folder, including the `vendor` folder.
3. Go to **Settings → Pages → Source: Deploy from branch → main / root → Save**.
4. After about a minute, the site is live at `https://YOURNAME.github.io/vessel-doors/`.

### 4. Put it on each phone
Open the link in **Safari** (iPhone) or **Chrome** (Android) and sign in.
- iPhone: tap **Share → Add to Home Screen**
- Android: tap **⋮ → Add to Home screen / Install app**

When it asks to use your location, allow it. If you accidentally deny it, go to Settings → Safari → Location (iPhone) or Chrome site settings (Android).

---

## Adding or removing a rep later
- **Add:** in Supabase, open Table Editor → `team_members` → Insert a row. Then go to Authentication → Add user.
- **Remove:** delete their row in `team_members`. They lose access right away, even if they're still signed in. Then delete them under Authentication → Users.

## Demo mode
If `config.js` has no keys, the app runs in demo mode, and doors save only on that one phone. You can use it to try the app before setting up Supabase.

## Known limits
- **No offline mode.** Saving a door needs a signal.
- **Map, address and satellite services:** the street map comes from OpenStreetMap, and the auto-address comes from OpenStreetMap's Nominatim service. Both are free services with fair-use limits, which a few reps are well within. The satellite layer is Esri imagery. Esri's free use terms are unclear for a business, so if you want to be strict, set `SATELLITE: false` in `config.js`.
- **Supabase free tier pauses a project after about a week with no activity.** Daily use keeps it awake. If it pauses, click **Restore** in the dashboard.
- **Customer privacy:** homeowner names, phones and notes are customer data. Remove reps from `team_members` the day they leave.
