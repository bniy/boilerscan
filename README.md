# BoilerScan — BoilerCoin (BOIL) Explorer

A $0/month, static Ethereum Sepolia block explorer for **BoilerCoin (`BOIL`)** on the **cityboiler** Minecraft server, hosted on GitHub Pages.

## Features
* Live **Total Supply**, **Burned (`0x...dEaD`)**, **Central Bank Tax %**, and **Holder Count** directly from Ethereum Sepolia RPC
* **Recent On-Chain Activity** feed with `MINT`, `TRANSFER`, `BRIBE`, `BURN`, and `🚨 WHALE` badges
* **Live BOIL Richlist** (crowns `#1` player as `CEO`)
* **Wallet & Transaction Inspector** with clickable Sepolia Etherscan links
* **One-Click "Add BOIL to MetaMask"** button using the cityboiler Discord icon

## Switching to a New Contract
When you deploy the final server contract, open `config.js` and update `CONTRACT_ADDRESS` (and `DEPLOY_BLOCK` to the new deployment block number). You can also preview any contract on the fly by adding `?contract=0x...` to the URL.
