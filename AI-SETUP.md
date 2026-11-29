# AI (Google Gemini, free) — one-time setup

The AI function `vt-ai` and its usage counter are already installed on your Supabase project.
Only the key is missing. Do this once (2 minutes):

1. Go to https://aistudio.google.com/apikey -> **Create API key** (free, no card). Copy it.
2. Supabase dashboard -> project **Visutra** -> **Edge Functions** -> **Secrets** -> **Add new secret**
   - Name: `GEMINI_API_KEY`   Value: (paste the key)   -> Save.
3. (Optional) more secrets: `VT_AI_DAILY_LIMIT` = 30 (AI uses per user per day), `GEMINI_MODEL` = `gemini-3.1-flash-lite`.
4. Upload the website files from the zip (keep the folders), press Ctrl+F5.

Where to use it
- Billing -> Order Sheet -> My products: add a photo, tap **Fill details from photo (AI)**.
- Billing -> Purchases -> New Purchase: tap **Scan supplier bill (AI)**.
The AI only fills the form. Check it, then Save.

Privacy: on Google's free tier the photos you send may be used by Google to improve its products. Do not scan bills with customer phone numbers you want private.
