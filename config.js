// BoilerScan Configuration
// When you deploy a new BoilerCoin contract for the real server,
// just update CONTRACT_ADDRESS (and optionally DEPLOY_BLOCK) here!
window.BOILERSCAN_CONFIG = {
  NETWORK_NAME: "Ethereum Sepolia",
  CHAIN_ID: 11155111,
  CHAIN_ID_HEX: "0xaa36a7",
  RPC_URL: "https://ethereum-sepolia-rpc.publicnode.com",
  ETHERSCAN_BASE: "https://sepolia.etherscan.io",

  // Permanent BoilerCoin v1.2.0 UUPS proxy address (can also override via ?contract=0x... in the URL)
  CONTRACT_ADDRESS: "0x5c9bf8824B56E553A2fC3B9706BD2d59Cba5d49d",

  // Approximate block the contract was deployed at (speeds up full history scanning)
  DEPLOY_BLOCK: 12437150,

  // Fallback token logo if on-chain tokenLogoURI() is empty
  FALLBACK_LOGO_URL:
    "https://cdn.discordapp.com/icons/1074736383073206402/ce5758b0cfcdf961ac280013ab184bc4.png?size=256",

  // Transfers >= this amount of BOIL get a Whale Alert badge
  WHALE_THRESHOLD_BOIL: 500,

  // Optional friendly labels for known addresses (all lowercase keys)
  KNOWN_LABELS: {
    "0x000000000000000000000000000000000000dead": "0x...dEaD (Burn Pit)",
    "0x0000000000000000000000000000000000000000": "Genesis Mint"
  }
};
