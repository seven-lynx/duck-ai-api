QVD IS SOME SORT OF CHAT IDENTIFIER
EACH CHAT HISTORY HAS ITS OWN CHAIN OF QVD

STATUS -> GENERATE NEW QVD
FIRST MESSAGE (SEND QVD) -> GET BACK NEW QVD

THE NEW QVD CAN ONLY BE USED TO CONTINUE THAT MESSAGE

MESSAGES WITH DIFFERENT HISTORY WON'T WORK

# Duck AI API

## Project Overview

A wrapper around GitHub DuckDuckGo AI API to make it OpenAI compatible, making it usable for other tools.

## Using with npx

You can run the project directly using npx:

```sh
npx duck-ai-api@latest
```

With options:

```sh
npx duck-ai-api --port 8080
```

### Command Line Options

The server accepts several command line options:

| Option         | Description                                      | Default          |
| -------------- | ------------------------------------------------ | ---------------- |
| --port, -p     | Port to listen on                                | 4141             |
| --host, -h     | Loopback host to bind (localhost, 127.0.0.0/8, ::1) | 127.0.0.1     |
| --config, -c   | Path to a JSON config file                       | none             |
| --verbose, -v  | Enable verbose logging                           | false            |
| --print-config | Print the resolved configuration as JSON and exit | false           |

### Configuration

The server only binds to loopback addresses; a non-loopback host is rejected at startup.
Resolution order is defaults, config file, environment variables, then CLI flags.

Config file: pass `--config <path>` or set `DUCK_API_CONFIG`, or place
`duck-ai-api.config.json` in the working directory. Keys are `host`, `port`,
`verbose` and `baseUrl`:

```json
{
  "host": "127.0.0.1",
  "port": 4141,
  "verbose": false,
  "baseUrl": "https://duckduckgo.com/duckchat/v1"
}
```

Environment variables: `DUCK_API_HOST`, `DUCK_API_PORT`, `DUCK_API_VERBOSE`,
`DUCK_API_BASE_URL` and `DUCK_API_CONFIG`.

### Health

`GET /health` returns status, version, model count and queue fields:

```sh
curl http://127.0.0.1:4141/health
```

## Tested Tools Compatibility

| Tool                                                             | Status | Notes                                                                 |
| ---------------------------------------------------------------- | ------ | --------------------------------------------------------------------- |
| [Aider](https://github.com/Aider-AI/aider)                       | Full   | Fully compatible                                                      |
| [bolt.diy](https://github.com/stackblitz-labs/bolt.diy)          | Full   | Fully compatible; use any random API key in UI if models fail to load |
| [Page Assist](https://github.com/n4ze3m/page-assist)             | Full   | Fully compatible                                                      |
| [Kobold AI Lite](https://github.com/LostRuins/lite.koboldai.net) | Full   | Fully compatible                                                      |

**Note:** In general, any application that uses the standard OpenAI-compatible `/chat/completions` and `/models` endpoints should work with this API.
