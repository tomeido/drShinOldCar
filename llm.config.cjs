// This app shares the already supervised Qwen3.5-0.8B server on port 8082.
// Start it with: ~/llm/s10e-local-llm/llm start
// The former dedicated 2B server on 8083 was retired to reduce memory pressure.
// Keep this config empty so old deployment commands cannot launch another model.
module.exports = { apps: [] };
