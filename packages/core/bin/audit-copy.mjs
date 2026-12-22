#!/usr/bin/env node
import { main } from '../dist/audit/service/copy/main.js';

process.exitCode = await main(process.argv.slice(2), process.env);
