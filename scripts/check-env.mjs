// Refuse any Vercel build with test mode set: fixture endpoints exist only in the local runner.
if ((process.env.VERCEL || process.env.VERCEL_ENV) && process.env.RADAR_TEST_MODE) {
  console.error('RADAR_TEST_MODE must not be set for deployed builds.');
  process.exit(1);
}
