# ValidUser Plus

Fork of [k1ng_op's ValidUser](https://github.com/Valenced/valenced-community-plugins/tree/main/plugins/valid-user), GPL-3.0, with automatic mention resolution for normal messages, bot embeds, components and nested message content. It uses loaded Discord user objects and the existing Discord HTTP client, with paced requests, deduplication and refusal backoff. For logs that explicitly pair a footer user ID with an author name, a denied lookup can display that already-visible label as plain text (log name); it is not a verified user nor a clickable fake profile. When Discord denies a tapped profile link, the plugin shows an explicitly labeled local preview with the cached display name, username and user ID, preserving the original Copy User ID action. No restricted profile data is fetched and no remote messages are modified.

Maintained by [ltseverydayyou](https://github.com/ltseverydayyou) | [Discord](https://discord.com/users/641335879381680129).

Build from the repository root with Node.js:

    node validuser-tools/build.mjs
    node validuser-tools/test.mjs

Zip only manifest.json and index.js from validuser-dist. In Valenced, disable the original ValidUser, open Plugins > Advanced > Install from file and enable ValidUser Plus. On an update, reload Discord and confirm the plugin remains enabled.
