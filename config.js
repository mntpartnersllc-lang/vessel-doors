// Paste your two Supabase values here (Supabase > Project Settings > API).
// Leave both blank to run in DEMO mode: data stays on that one phone only.
window.VESSEL_CONFIG = {
  SUPABASE_URL: "https://qnayogqnjlorhflypdln.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFuYXlvZ3FuamxvcmhmbHlwZGxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNzc1NzEsImV4cCI6MjExMTY1MzU3MX0.UDc_IiFEa8i2YKAjnUgcnfXHf7h1YuDWuli1U9rJAdY", // public key — safe here
  HOME: [32.9343, -97.0781], // map starts here (Grapevine) until GPS kicks in
  SATELLITE: true          // show the Satellite toggle (see README note on Esri terms)
};
