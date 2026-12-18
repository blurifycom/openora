---
root: false
targets:
  - '*'
description: Deployment topology - how a process selects modules, queues, consumer groups and realtime namespace, and how a remote plugin reaches another service.
globs:
  - 'packages/core/src/server/runtime/**'
  - 'packages/core/src/server/plugin-host/**'
  - 'packages/core/src/**/*-remote/**'
---

# Deployment topology

Before changing the runtime, the plugin host or a `*-remote` plugin, read `docs/standards/deployment-topology.md`. It owns service placement (`defineServices`, ADR-0071), routeless modules, `JOB_WORKERS`, consumer groups, `REALTIME_NAMESPACE`, `chat-remote`, the account reader, the remote session resolver and the remote admin security policy.
