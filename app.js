(() => {
  const cfg = window.BOILERSCAN_CONFIG;
  const params = new URLSearchParams(window.location.search);
  const CONTRACT_ADDRESS = ethers.isAddress(params.get("contract") || "")
    ? params.get("contract")
    : cfg.CONTRACT_ADDRESS;

  const DEAD_ADDRESS = "0x000000000000000000000000000000000000dead";
  const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

  const ABI = [
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function totalSupply() view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function owner() view returns (address)",
    "function tokenLogoURI() view returns (string)",
    "function transferTaxBps() view returns (uint256)",
    "function dailyMintLimit() view returns (uint256)",
    "function isMinter(address) view returns (bool)",
    "function isBurner(address) view returns (bool)",
    "function remainingDailyMint(address) view returns (uint256)",
    "function grantMinter(address account)",
    "function revokeMinter(address account)",
    "function grantBurner(address account)",
    "function revokeBurner(address account)",
    "function setDailyMintLimit(uint256 newDailyMintLimit)",
    "function setTransferTaxBps(uint256 newTaxBps)",
    "function mint(address to, uint256 amount, string reason)",
    "function adminBurn(address target, uint256 bps)",
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event ServerMint(address indexed to, uint256 amount, string reason)",
    "event VillagerBribed(address indexed briber, address indexed recipient, uint256 amount)",
    "event AdminBurn(address indexed target, uint256 burnedAmount)"
  ];

  const provider = new ethers.JsonRpcProvider(cfg.RPC_URL);
  const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);

  const state = {
    symbol: "BOIL",
    decimals: 18,
    logoUrl: cfg.FALLBACK_LOGO_URL,
    owner: null,
    totalSupply: 0n,
    recentTransfers: [],
    activeFilter: "ALL",
    currentInspection: null,
    blockTimestamps: new Map(),
    labels: {
      [DEAD_ADDRESS]: "0x...dEaD (Burn Pit)",
      [ZERO_ADDRESS]: "Genesis Mint"
    }
  };

  // Merge user-configured labels (strip emojis if any)
  if (cfg.KNOWN_LABELS) {
    for (const [k, v] of Object.entries(cfg.KNOWN_LABELS)) {
      const lower = k.toLowerCase();
      if (lower !== DEAD_ADDRESS && lower !== ZERO_ADDRESS) {
        state.labels[lower] = v;
      }
    }
  }

  const $ = (id) => document.getElementById(id);

  // Theme management (defaults to warm paper light ledger)
  function applyTheme(theme) {
    if (theme === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
      $("btn-theme").textContent = "Light mode";
    } else {
      document.documentElement.removeAttribute("data-theme");
      $("btn-theme").textContent = "Dark mode";
    }
    localStorage.setItem("boilerscan_theme", theme);
  }

  applyTheme(localStorage.getItem("boilerscan_theme") || "light");
  $("btn-theme").addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    applyTheme(isDark ? "light" : "dark");
  });

  function shortAddr(addr) {
    if (!addr) return "—";
    const lower = addr.toLowerCase();
    if (state.labels[lower]) return state.labels[lower];
    return addr.slice(0, 6) + "…" + addr.slice(-4);
  }

  function shortHash(hash) {
    if (!hash) return "—";
    return hash.slice(0, 10) + "…" + hash.slice(-6);
  }

  function fmtBoil(rawWei, maxFrac = 2) {
    const num = Number(ethers.formatUnits(rawWei, state.decimals));
    if (!Number.isFinite(num)) return ethers.formatUnits(rawWei, state.decimals);
    return num.toLocaleString(undefined, { maximumFractionDigits: maxFrac });
  }

  function fmtAge(timestampSec) {
    if (!timestampSec) return "—";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(timestampSec));
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  async function queryLogsChunked(filter, fromBlock, toBlock, chunkSize = 10000) {
    const results = [];
    for (let start = fromBlock; start <= toBlock; start += chunkSize) {
      const end = Math.min(toBlock, start + chunkSize - 1);
      try {
        const chunk = await contract.queryFilter(filter, start, end);
        results.push(...chunk);
      } catch (err) {
        console.warn(`Log query failed for [${start}, ${end}]:`, err);
      }
    }
    return results;
  }

  async function fetchBlockTimestamps(blockNumbers) {
    const unique = Array.from(new Set(blockNumbers)).filter((b) => !state.blockTimestamps.has(b));
    await Promise.all(
      unique.slice(0, 25).map(async (bn) => {
        try {
          const blk = await provider.getBlock(bn);
          if (blk) state.blockTimestamps.set(bn, blk.timestamp);
        } catch (_) {}
      })
    );
  }

  async function refreshAll() {
    $("tx-status").textContent = "Syncing...";
    $("contract-addr").textContent = CONTRACT_ADDRESS;
    $("link-etherscan-token").href = `${cfg.ETHERSCAN_BASE}/token/${CONTRACT_ADDRESS}`;

    try {
      const [blockNumber, feeData, symbol, decimals, totalSupply, deadBal] = await Promise.all([
        provider.getBlockNumber(),
        provider.getFeeData().catch(() => null),
        contract.symbol().catch(() => "BOIL"),
        contract.decimals().catch(() => 18n),
        contract.totalSupply(),
        contract.balanceOf(DEAD_ADDRESS)
      ]);

      state.symbol = symbol;
      state.decimals = Number(decimals);
      state.totalSupply = totalSupply;

      $("util-block").textContent = `#${blockNumber.toLocaleString()}`;
      if (feeData && feeData.gasPrice) {
        const gwei = Number(ethers.formatUnits(feeData.gasPrice, "gwei"));
        $("util-gas").textContent = `${gwei < 0.01 ? "<0.01" : gwei.toFixed(2)} Gwei`;
      }

      $("stat-supply").textContent = `${fmtBoil(totalSupply, 2)} ${state.symbol}`;

      // Owner & Treasury reserve
      let treasuryBal = 0n;
      try {
        const ownerAddr = await contract.owner();
        state.owner = ownerAddr.toLowerCase();
        if (!state.labels[state.owner]) {
          state.labels[state.owner] = "Central Bank";
        }
        treasuryBal = await contract.balanceOf(ownerAddr);
      } catch (_) {}

      $("stat-treasury").textContent = `${fmtBoil(treasuryBal, 2)} ${state.symbol}`;
      const circulating = totalSupply > (treasuryBal + deadBal)
        ? totalSupply - treasuryBal - deadBal
        : 0n;
      $("stat-circulating").textContent = `Players hold: ${fmtBoil(circulating, 2)} ${state.symbol}`;

      // Update proportional supply bar (Players vs Treasury)
      const visibleSupply = circulating + treasuryBal;
      if (visibleSupply > 0n) {
        const pct = (part) => Number((part * 10000n) / visibleSupply) / 100;
        $("bar-players").style.width = `${pct(circulating)}%`;
        $("bar-treasury").style.width = `${pct(treasuryBal)}%`;
      }

      try {
        const logo = await contract.tokenLogoURI();
        if (logo && logo.startsWith("http")) {
          state.logoUrl = logo.replace(".webp", ".png");
          $("token-logo").src = state.logoUrl;
        }
      } catch (_) {}

      try {
        const taxBps = await contract.transferTaxBps();
        $("stat-tax").textContent = `${(Number(taxBps) / 100).toFixed(1)}%`;
      } catch (_) {
        $("stat-tax").textContent = "0%";
      }

      const fromBlock = Math.max(cfg.DEPLOY_BLOCK || 0, blockNumber - 80000);
      const [transfers, bribes, mints] = await Promise.all([
        queryLogsChunked(contract.filters.Transfer(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.VillagerBribed(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.ServerMint(), fromBlock, blockNumber)
      ]);

      // Bribes are intentionally omitted from the public BoilerScan feed
      const bribeTxSet = new Set(bribes.map((l) => l.transactionHash.toLowerCase()));
      const mintReasonMap = new Map();
      for (const m of mints) {
        mintReasonMap.set(m.transactionHash.toLowerCase(), m.args?.reason || "");
      }

      state.recentTransfers = transfers
        .filter((log) => !bribeTxSet.has(log.transactionHash.toLowerCase()))
        .map((log) => {
          const from = log.args.from;
          const to = log.args.to;
          const value = log.args.value;
          const txHash = log.transactionHash;
          const lowerHash = txHash.toLowerCase();

          let kind = "TRANSFER";
          if (from.toLowerCase() === ZERO_ADDRESS) kind = "MINT";
          else if (to.toLowerCase() === DEAD_ADDRESS || to.toLowerCase() === ZERO_ADDRESS) kind = "BURN";

          const numVal = Number(ethers.formatUnits(value, state.decimals));
          const isWhale = kind !== "MINT" && numVal >= (cfg.WHALE_THRESHOLD_BOIL || 500);

          return {
            kind,
            isWhale,
            reason: mintReasonMap.get(lowerHash) || "",
            txHash,
            from,
            to,
            value,
            blockNumber: log.blockNumber
          };
        })
        .reverse();

      await fetchBlockTimestamps(state.recentTransfers.slice(0, 40).map((t) => t.blockNumber));
      renderTransfers();
      await renderHolders(transfers);

      $("tx-status").textContent = `${state.recentTransfers.length} records`;
      $("last-updated").textContent = `Synced ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      console.error("BoilerScan sync error:", err);
      $("tx-status").textContent = `RPC error`;
    }
  }

  function renderTransfers() {
    const tbody = $("tx-tbody");
    const filtered = state.activeFilter === "ALL"
      ? state.recentTransfers
      : state.recentTransfers.filter((t) => t.kind === state.activeFilter);

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty-row">No matching ledger entries.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.slice(0, 40).map((t) => {
      const tagClass = `tag-${t.kind.toLowerCase()}`;
      const whaleTag = t.isWhale ? `<span class="tag tag-whale">WHALE</span>` : "";
      const reasonHtml = t.reason ? `<div class="reason-note">${escapeHtml(t.reason)}</div>` : "";
      const age = fmtAge(state.blockTimestamps.get(t.blockNumber));

      return `
        <tr>
          <td><span class="tag ${tagClass}">${t.kind}</span>${whaleTag}</td>
          <td class="mono">
            <button class="addr-btn" data-tx="${t.txHash}">${shortHash(t.txHash)}</button>
            <a class="ext-link" href="${cfg.ETHERSCAN_BASE}/tx/${t.txHash}" target="_blank" rel="noopener" title="View on Sepolia Etherscan">&nearr;</a>
          </td>
          <td class="mono muted" title="Block #${t.blockNumber}">${age}</td>
          <td>
            <button class="addr-btn" data-addr="${t.from}">${escapeHtml(shortAddr(t.from))}</button>
            <span class="muted">&rarr;</span>
            <button class="addr-btn" data-addr="${t.to}">${escapeHtml(shortAddr(t.to))}</button>
            ${reasonHtml}
          </td>
          <td class="num mono">${fmtBoil(t.value, 4)} ${escapeHtml(state.symbol)}</td>
        </tr>
      `;
    }).join("");
  }

  async function renderHolders(transferLogs) {
    const candidates = new Set();
    for (const log of transferLogs) {
      const to = log.args.to.toLowerCase();
      if (to !== ZERO_ADDRESS && to !== DEAD_ADDRESS) {
        candidates.add(to);
      }
    }

    const balances = await Promise.all(
      Array.from(candidates).map(async (addr) => {
        try {
          const bal = await contract.balanceOf(addr);
          return { addr, bal };
        } catch (_) {
          return { addr, bal: 0n };
        }
      })
    );

    const active = balances
      .filter((h) => h.bal > 0n)
      .sort((a, b) => (b.bal > a.bal ? 1 : b.bal < a.bal ? -1 : 0));

    $("stat-holders").textContent = String(active.length);

    const tbody = $("holders-tbody");
    if (!active.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-row">No active accounts.</td></tr>`;
      return;
    }

    let ceoAssigned = false;
    tbody.innerHTML = active.slice(0, 20).map((h, idx) => {
      let rankCell = `${idx + 1}`;
      if (!ceoAssigned && h.addr !== state.owner) {
        rankCell = `<span class="tag tag-ceo">CEO</span>`;
        ceoAssigned = true;
      }
      const sharePct = state.totalSupply > 0n
        ? (Number((h.bal * 10000n) / state.totalSupply) / 100).toFixed(2) + "%"
        : "—";

      return `
        <tr>
          <td class="mono">${rankCell}</td>
          <td>
            <button class="addr-btn" data-addr="${h.addr}">${escapeHtml(shortAddr(h.addr))}</button>
            <a class="ext-link" href="${cfg.ETHERSCAN_BASE}/address/${h.addr}" target="_blank" rel="noopener">&nearr;</a>
          </td>
          <td class="num mono">${fmtBoil(h.bal, 2)}</td>
          <td class="num mono muted">${sharePct}</td>
        </tr>
      `;
    }).join("");
  }

  async function inspectQuery(rawQuery, updateHash = true) {
    const q = rawQuery.trim();
    if (!q) return;

    const panel = $("inspector");
    const title = $("inspector-title");
    const body = $("inspector-body");
    panel.classList.remove("hidden");
    body.innerHTML = `<div class="muted mono">Querying Sepolia RPC...</div>`;

    if (ethers.isAddress(q)) {
      state.currentInspection = `address/${q}`;
      if (updateHash) history.replaceState(null, "", `#address/${q}`);
      title.textContent = "Account Record";

      try {
        const [boilBal, ethBal, nonce] = await Promise.all([
          contract.balanceOf(q),
          provider.getBalance(q),
          provider.getTransactionCount(q)
        ]);
        const label = state.labels[q.toLowerCase()] || "Unlabeled Player Account";
        const related = state.recentTransfers
          .filter((t) => t.from.toLowerCase() === q.toLowerCase() || t.to.toLowerCase() === q.toLowerCase())
          .slice(0, 10);

        const relatedHtml = related.length
          ? `<div class="inspector-subhead">Recent ${escapeHtml(state.symbol)} Entries</div>
             <div class="table-scroll"><table class="ledger-table"><tbody>` +
            related.map((t) => `
              <tr>
                <td><span class="tag tag-${t.kind.toLowerCase()}">${t.kind}</span></td>
                <td class="mono"><button class="addr-btn" data-tx="${t.txHash}">${shortHash(t.txHash)}</button></td>
                <td>${escapeHtml(shortAddr(t.from))} &rarr; ${escapeHtml(shortAddr(t.to))}</td>
                <td class="num mono">${fmtBoil(t.value, 4)} ${escapeHtml(state.symbol)}</td>
              </tr>`).join("") + `</tbody></table></div>`
          : `<div class="muted" style="margin-top:12px">No recent ${escapeHtml(state.symbol)} activity in scanned blocks.</div>`;

        body.innerHTML = `
          <table class="kv-table">
            <tr><td class="kv-k">Address</td><td class="kv-v mono">${escapeHtml(q)} <a class="ext-link" href="${cfg.ETHERSCAN_BASE}/address/${q}" target="_blank" rel="noopener">Etherscan &nearr;</a></td></tr>
            <tr><td class="kv-k">Classification</td><td class="kv-v">${escapeHtml(label)}</td></tr>
            <tr><td class="kv-k">${escapeHtml(state.symbol)} Balance</td><td class="kv-v mono"><strong>${fmtBoil(boilBal, 4)} ${escapeHtml(state.symbol)}</strong></td></tr>
            <tr><td class="kv-k">Gas Balance</td><td class="kv-v mono">${Number(ethers.formatEther(ethBal)).toFixed(6)} Sepolia ETH</td></tr>
            <tr><td class="kv-k">Outgoing Nonce</td><td class="kv-v mono">${nonce}</td></tr>
          </table>
          ${relatedHtml}
        `;
      } catch (err) {
        body.innerHTML = `<div class="val-burn mono">Error: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
      state.currentInspection = `tx/${q}`;
      if (updateHash) history.replaceState(null, "", `#tx/${q}`);
      title.textContent = "Transaction Receipt";

      try {
        const [tx, receipt] = await Promise.all([
          provider.getTransaction(q),
          provider.getTransactionReceipt(q)
        ]);
        if (!tx) {
          body.innerHTML = `<div class="val-burn">Transaction not found on Ethereum Sepolia.</div>`;
          return;
        }
        const statusTag = !receipt
          ? `<span class="tag tag-whale">PENDING</span>`
          : receipt.status === 1
            ? `<span class="tag tag-mint">CONFIRMED</span>`
            : `<span class="tag tag-burn">REVERTED</span>`;

        body.innerHTML = `
          <table class="kv-table">
            <tr><td class="kv-k">Tx Hash</td><td class="kv-v mono">${escapeHtml(q)} <a class="ext-link" href="${cfg.ETHERSCAN_BASE}/tx/${q}" target="_blank" rel="noopener">Etherscan &nearr;</a></td></tr>
            <tr><td class="kv-k">Status</td><td class="kv-v">${statusTag}</td></tr>
            <tr><td class="kv-k">Block</td><td class="kv-v mono">${receipt ? "#" + receipt.blockNumber : "Pending"}</td></tr>
            <tr><td class="kv-k">From</td><td class="kv-v mono"><button class="addr-btn" data-addr="${tx.from}">${escapeHtml(tx.from)}</button></td></tr>
            <tr><td class="kv-k">To</td><td class="kv-v mono">${tx.to ? `<button class="addr-btn" data-addr="${tx.to}">${escapeHtml(tx.to)}</button>` : "(Contract Creation)"}</td></tr>
            <tr><td class="kv-k">ETH Value</td><td class="kv-v mono">${ethers.formatEther(tx.value)} Sepolia ETH</td></tr>
            <tr><td class="kv-k">Gas Used</td><td class="kv-v mono">${receipt ? receipt.gasUsed.toLocaleString() : "—"}</td></tr>
          </table>
        `;
      } catch (err) {
        body.innerHTML = `<div class="val-burn mono">Error: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    state.currentInspection = null;
    title.textContent = "Invalid Query";
    body.innerHTML = `<div class="val-burn">Enter a valid 42-character wallet address or 66-character transaction hash starting with 0x.</div>`;
  }

  async function addToMetaMask() {
    if (!window.ethereum) {
      alert("No Web3 wallet (such as MetaMask) detected in this browser.");
      return;
    }
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: cfg.CHAIN_ID_HEX }]
      });
    } catch (_) {}

    try {
      await window.ethereum.request({
        method: "wallet_watchAsset",
        params: {
          type: "ERC20",
          options: {
            address: CONTRACT_ADDRESS,
            symbol: state.symbol,
            decimals: state.decimals,
            image: state.logoUrl
          }
        }
      });
    } catch (err) {
      alert("Could not add BOIL to MetaMask: " + (err.message || err));
    }
  }

  // Event listeners
  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    inspectQuery($("search-input").value);
  });

  $("btn-close-inspector").addEventListener("click", () => {
    $("inspector").classList.add("hidden");
    state.currentInspection = null;
    history.replaceState(null, "", window.location.pathname + window.location.search);
  });

  $("btn-share-inspector").addEventListener("click", async () => {
    if (!state.currentInspection) return;
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}#${state.currentInspection}`;
    await navigator.clipboard.writeText(url);
    $("btn-share-inspector").textContent = "Copied";
    setTimeout(() => ($("btn-share-inspector").textContent = "Copy permalink"), 1500);
  });

  $("btn-refresh").addEventListener("click", () => refreshAll());
  $("btn-metamask").addEventListener("click", () => addToMetaMask());

  $("btn-copy-contract").addEventListener("click", async () => {
    await navigator.clipboard.writeText(CONTRACT_ADDRESS);
    $("btn-copy-contract").textContent = "Copied";
    setTimeout(() => ($("btn-copy-contract").textContent = "Copy"), 1500);
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.activeFilter = tab.getAttribute("data-filter");
      renderTransfers();
    });
  });

  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest(".addr-btn");
    if (!btn) return;
    const addr = btn.getAttribute("data-addr");
    const tx = btn.getAttribute("data-tx");
    if (addr) {
      $("search-input").value = addr;
      inspectQuery(addr);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (tx) {
      $("search-input").value = tx;
      inspectQuery(tx);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  // ---- Supreme Authority Console (strictly client-side in browser memory) ----
  let activeSigner = null;

  function authLog(html) {
    $("auth-log").innerHTML = html;
  }

  async function refreshAuthorityStatus() {
    if (!activeSigner) return;
    try {
      const addr = await activeSigner.getAddress();
      const [ethBal, isOwner, isMinter, isBurner] = await Promise.all([
        provider.getBalance(addr),
        contract.owner().then((o) => o.toLowerCase() === addr.toLowerCase()).catch(() => false),
        contract.isMinter(addr).catch(() => false),
        contract.isBurner(addr).catch(() => false)
      ]);
      const roles = [];
      if (isOwner) roles.push("SUPREME AUTHORITY");
      else {
        if (isMinter) roles.push("MINTER");
        if (isBurner) roles.push("BURNER");
      }
      const roleStr = roles.length ? roles.join(" + ") : "NO ROLE";
      $("auth-wallet-bar").textContent = `Signer: ${addr}  |  Role: ${roleStr}  |  Gas: ${Number(ethers.formatEther(ethBal)).toFixed(5)} Sepolia ETH`;
      $("auth-status").textContent = roles.length ? `Unlocked — ${roleStr}` : "Unlocked (read-only)";

      try {
        const cap = await contract.dailyMintLimit();
        $("auth-current-limit").textContent = `Current cap: ${fmtBoil(cap, 2)} ${state.symbol} / 24h`;
      } catch (_) {
        $("auth-current-limit").textContent = "Current cap: (upgrade to v2 contract)";
      }
    } catch (err) {
      authLog(`<span class="val-burn">Status check failed: ${escapeHtml(err.message)}</span>`);
    }
  }

  function showUnlockedConsole() {
    $("auth-unlock-box").classList.add("hidden");
    $("auth-controls").classList.remove("hidden");
    $("btn-auth-lock").classList.remove("hidden");
    $("auth-key-input").value = "";
    refreshAuthorityStatus();
  }

  function lockConsole() {
    activeSigner = null;
    $("auth-key-input").value = "";
    $("auth-controls").classList.add("hidden");
    $("btn-auth-lock").classList.add("hidden");
    $("auth-unlock-box").classList.remove("hidden");
    $("auth-status").textContent = "Locked — signs locally in your browser";
    authLog("");
  }

  async function runSignedTx(label, fn) {
    if (!activeSigner) {
      authLog(`<span class="val-burn">Unlock the console first.</span>`);
      return;
    }
    try {
      authLog(`Submitting ${escapeHtml(label)} to Ethereum Sepolia...`);
      const writable = contract.connect(activeSigner);
      const tx = await fn(writable);
      authLog(
        `Broadcasted ${escapeHtml(label)} — waiting for confirmation (~12s)... ` +
        `<button class="addr-btn" data-tx="${tx.hash}">${shortHash(tx.hash)}</button>`
      );
      await tx.wait();
      authLog(
        `<span style="color:var(--green)">Confirmed: ${escapeHtml(label)}</span> ` +
        `<button class="addr-btn" data-tx="${tx.hash}">${shortHash(tx.hash)}</button> ` +
        `<a class="ext-link" href="${cfg.ETHERSCAN_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">Etherscan &nearr;</a>`
      );
      refreshAll();
      refreshAuthorityStatus();
    } catch (err) {
      const msg = err.shortMessage || err.reason || err.message || String(err);
      authLog(`<span class="val-burn">Failed (${escapeHtml(label)}): ${escapeHtml(msg)}</span>`);
    }
  }

  $("btn-authority").addEventListener("click", () => {
    $("authority-panel").classList.toggle("hidden");
  });

  $("btn-close-authority").addEventListener("click", () => {
    $("authority-panel").classList.add("hidden");
  });

  $("btn-auth-lock").addEventListener("click", lockConsole);

  $("btn-auth-unlock-key").addEventListener("click", () => {
    const raw = $("auth-key-input").value.trim();
    const key = raw.startsWith("0x") ? raw : "0x" + raw;
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
      alert("Enter a valid 64-character hex private key.");
      return;
    }
    activeSigner = new ethers.Wallet(key, provider);
    showUnlockedConsole();
  });

  $("btn-auth-unlock-mm").addEventListener("click", async () => {
    if (!window.ethereum) {
      alert("No Web3 wallet (MetaMask) detected in this browser.");
      return;
    }
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: cfg.CHAIN_ID_HEX }]
      });
    } catch (_) {}
    try {
      const browserProvider = new ethers.BrowserProvider(window.ethereum);
      activeSigner = await browserProvider.getSigner();
      showUnlockedConsole();
    } catch (err) {
      alert("MetaMask connection failed: " + (err.message || err));
    }
  });

  $("btn-grant-minter").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span class="val-burn">Enter a valid 0x address.</span>`);
    runSignedTx(`Grant Minter to ${shortAddr(addr)}`, (c) => c.grantMinter(addr));
  });

  $("btn-revoke-minter").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span class="val-burn">Enter a valid 0x address.</span>`);
    runSignedTx(`Revoke Minter from ${shortAddr(addr)}`, (c) => c.revokeMinter(addr));
  });

  $("btn-grant-burner").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span class="val-burn">Enter a valid 0x address.</span>`);
    runSignedTx(`Grant Burner to ${shortAddr(addr)}`, (c) => c.grantBurner(addr));
  });

  $("btn-revoke-burner").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span class="val-burn">Enter a valid 0x address.</span>`);
    runSignedTx(`Revoke Burner from ${shortAddr(addr)}`, (c) => c.revokeBurner(addr));
  });

  $("btn-cb-check").addEventListener("click", async () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span class="val-burn">Enter a valid 0x address.</span>`);
    try {
      const [isMinter, isBurner, remaining] = await Promise.all([
        contract.isMinter(addr),
        contract.isBurner(addr),
        contract.remainingDailyMint(addr).catch(() => null)
      ]);
      const remStr = remaining === null ? "" : ` | Remaining daily mint: ${fmtBoil(remaining, 2)} ${state.symbol}`;
      authLog(
        `${escapeHtml(addr)} &rarr; Minter: <strong>${isMinter ? "YES" : "NO"}</strong> | Burner: <strong>${isBurner ? "YES" : "NO"}</strong>${remStr}`
      );
    } catch (err) {
      authLog(`<span class="val-burn">Check failed (deploy upgraded BoilerCoin.sol first): ${escapeHtml(err.message)}</span>`);
    }
  });

  $("btn-set-limit").addEventListener("click", () => {
    const val = $("limit-amount").value.trim();
    if (val === "" || Number(val) < 0) return authLog(`<span class="val-burn">Enter a non-negative BOIL amount.</span>`);
    const wei = ethers.parseUnits(val, state.decimals);
    runSignedTx(`Set Daily Mint Cap to ${val} ${state.symbol}`, (c) => c.setDailyMintLimit(wei));
  });

  $("btn-freeze-limit").addEventListener("click", () => {
    runSignedTx("Freeze Central Banker Minting (0)", (c) => c.setDailyMintLimit(0n));
  });

  $("btn-set-tax").addEventListener("click", () => {
    const pct = Number($("tax-percent").value);
    if (!Number.isInteger(pct) || pct < 0 || pct > 50) {
      return authLog(`<span class="val-burn">Tax must be an integer between 0 and 50.</span>`);
    }
    runSignedTx(`Set Transfer Tax to ${pct}%`, (c) => c.setTransferTaxBps(BigInt(pct * 100)));
  });

  $("btn-do-mint").addEventListener("click", () => {
    const to = $("mint-to").value.trim();
    const amt = $("mint-amount").value.trim();
    const reason = $("mint-reason").value.trim() || "central_bank";
    if (!ethers.isAddress(to)) return authLog(`<span class="val-burn">Enter a valid recipient 0x address.</span>`);
    if (!amt || Number(amt) <= 0) return authLog(`<span class="val-burn">Enter an amount greater than 0.</span>`);
    const wei = ethers.parseUnits(amt, state.decimals);
    runSignedTx(`Mint ${amt} ${state.symbol} to ${shortAddr(to)}`, (c) => c.mint(to, wei, reason));
  });

  $("btn-do-burn").addEventListener("click", () => {
    const target = $("burn-target").value.trim();
    const pct = Number($("burn-percent").value);
    if (!ethers.isAddress(target)) return authLog(`<span class="val-burn">Enter a valid target 0x address.</span>`);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
      return authLog(`<span class="val-burn">Burn percent must be an integer between 1 and 100.</span>`);
    }
    runSignedTx(`Quiet Burn ${pct}% of ${shortAddr(target)}`, (c) => c.adminBurn(target, BigInt(pct * 100)));
  });

  function checkInitialHash() {
    const hash = window.location.hash.replace(/^#/, "");
    if (hash.startsWith("tx/") || hash.startsWith("address/")) {
      const val = hash.split("/")[1];
      if (val) {
        $("search-input").value = val;
        inspectQuery(val, false);
      }
    }
  }

  refreshAll().then(checkInitialHash);
  setInterval(refreshAll, 20000);
})();
