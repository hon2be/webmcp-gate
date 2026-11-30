# Lets a registry such as Glama build and run the relay in a sandbox to read its tools.
# It copies the committed single-file bundle, so the build needs no network and no npm.
FROM node:22-slim

WORKDIR /app
COPY plugins/claude/dist/cli.mjs ./cli.mjs

# The relay talks MCP over stdio, which is what a registry expects
ENTRYPOINT ["node", "/app/cli.mjs"]
