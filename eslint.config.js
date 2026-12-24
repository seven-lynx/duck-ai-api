import config from "@echristian/eslint-config"

export default config({
  ignores: [
    "scripts/badges.mjs",
    "scripts/bench-pool.mjs",
    "scripts/probe-status.mjs",
    "rundown.mjs",
    "fleet/duck-client.mjs",
    "fleet/calotype-backend.mjs",
  ],
})
