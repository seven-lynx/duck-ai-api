import config from "@echristian/eslint-config"

export default config({
  ignores: [
    "scripts/badges.mjs",
    "rundown.mjs",
    "fleet/duck-client.mjs",
    "fleet/calotype-backend.mjs",
  ],
})
