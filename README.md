# Stellar Hacks: Full Orbit

## What it does

## Who it is for

## How to run

## Stellar evidence (contract IDs / transaction hashes)

## What is mocked or unfinished

## Troubleshooting (corporate TLS)

On networks that intercept TLS, Node calls to npm, Friendbot, Horizon or RPC can fail with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. Tell Node to use the operating system certificate store.

PowerShell:

    $env:NODE_OPTIONS = "--use-system-ca"

The Stellar CLI (a Rust program) cannot reach Friendbot on such networks. Fund testnet accounts from Node instead.

## Tools used

- Kiro (coding assistant)
