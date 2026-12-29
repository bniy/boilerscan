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
    recentTransfers: [],
    labels: { ...(cfg.KNOWN_LABELS || {}) }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function shortAddr(addr) {
    if (!addr) return "—";
    const lower = addr.toLowerCase();
    if (state.labels[lower]) return state.labels[lower];
    return addr.slice(0, 6) + "..." + addr.slice(-4);
  }

  function shortHash(hash) {
    if (!hash) return "—";
    return hash.slice(0, 10) + "..." + hash.slice(-6);
  }

  function fmtBoil(rawWei, maxFrac = 2) {
    const num = Number(ethers.formatUnits(rawWei, state.decimals));
    if (!Number.isFinite(num)) return ethers.formatUnits(rawWei, state.decimals);
    return num.toLocaleString(undefined, { maximumFractionDigits: maxFrac });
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

  async function refreshAll() {
    $("tx-status").textContent = "Syncing with Sepolia...";
    $("contract-addr").textContent = CONTRACT_ADDRESS;
    $("link-etherscan-token").href = `${cfg.ETHERSCAN_BASE}/token/${CONTRACT_ADDRESS}`;

    try {
      const [blockNumber, symbol, decimals, totalSupply, deadBal] = await Promise.all([
        provider.getBlockNumber(),
        contract.symbol().catch(() => "BOIL"),
        contract.decimals().catch(() => 18n),
        contract.totalSupply(),
        contract.balanceOf(DEAD_ADDRESS)
      ]);

      state.symbol = symbol;
      state.decimals = Number(decimals);

      $("block-pill").textContent = `Block #${blockNumber.toLocaleString()}`;
      $("stat-supply").textContent = `${fmtBoil(totalSupply, 2)} ${state.symbol}`;
      $("stat-burned").textContent = `${fmtBoil(deadBal, 2)} ${state.symbol}`;

      // Optional fields (work on both v1 test contract and upgraded v2 contract)
      try {
        const ownerAddr = await contract.owner();
        state.owner = ownerAddr.toLowerCase();
        if (!state.labels[state.owner]) {
          state.labels[state.owner] = "🏛 Central Bank (Owner)";
        }
      } catch (_) {}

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

      // Scan Transfer + optional joke events from deploy block (capped to last 80k blocks)
      const fromBlock = Math.max(cfg.DEPLOY_BLOCK || 0, blockNumber - 80000);
      const [transfers, bribes, mints] = await Promise.all([
        queryLogsChunked(contract.filters.Transfer(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.VillagerBribed(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.ServerMint(), fromBlock, blockNumber)
      ]);

      const bribeTxSet = new Set(bribes.map((l) => l.transactionHash.toLowerCase()));
      const mintReasonMap = new Map();
      for (const m of mints) {
        mintReasonMap.set(m.transactionHash.toLowerCase(), m.args?.reason || "");
      }

      state.recentTransfers = transfers
        .map((log) => {
          const from = log.args.from;
          const to = log.args.to;
          const value = log.args.value;
          const txHash = log.transactionHash;
          const lowerHash = txHash.toLowerCase();

          let kind = "TRANSFER";
          if (from.toLowerCase() === ZERO_ADDRESS) kind = "MINT";
          else if (to.toLowerCase() === DEAD_ADDRESS || to.toLowerCase() === ZERO_ADDRESS) kind = "BURN";
          else if (bribeTxSet.has(lowerHash)) kind = "BRIBE";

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

      renderTransfers(state.recentTransfers);
      await renderHolders(transfers);

      $("tx-status").textContent = `${state.recentTransfers.length} event(s) since block #${fromBlock.toLocaleString()}`;
      $("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      console.error("Failed to load BoilerScan data:", err);
      $("tx-status").textContent = `RPC error: ${err.message || err}`;
    }
  }

  function renderTransfers(list) {
    const tbody = $("tx-tbody");
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty">No BoilerCoin transfers found yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.slice(0, 40).map((t) => {
      const badgeClass =
        t.kind === "MINT" ? "badge-mint" :
        t.kind === "BURN" ? "badge-burn" :
        t.kind === "BRIBE" ? "badge-bribe" : "badge-transfer";
      const whaleTag = t.isWhale ? ` <span class="badge badge-whale">🚨 WHALE</span>` : "";
      const reasonTag = t.reason ? `<div class="muted">${escapeHtml(t.reason)}</div>` : "";

      return `
        <tr>
          <td><span class="badge ${badgeClass}">${t.kind}</span>${whaleTag}</td>
          <td class="mono">
            <button class="addr-link" data-tx="${t.txHash}">${shortHash(t.txHash)}</button>
            <a href="${cfg.ETHERSCAN_BASE}/tx/${t.txHash}" target="_blank" rel="noopener" title="Open on Etherscan">↗</a>
          </td>
          <td>
            <button class="addr-link" data-addr="${t.from}">${escapeHtml(shortAddr(t.from))}</button>
            <span class="muted">→</span>
            <button class="addr-link" data-addr="${t.to}">${escapeHtml(shortAddr(t.to))}</button>
            ${reasonTag}
          </td>
          <td class="right mono">${fmtBoil(t.value, 4)} ${escapeHtml(state.symbol)}</td>
          <td class="right mono muted">#${t.blockNumber}</td>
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
      tbody.innerHTML = `<tr><td colspan="3" class="empty">No active holders yet.</td></tr>`;
      return;
    }

    // Crown the #1 non-owner player (or #1 overall) as [CEO]
    let ceoAssigned = false;
    tbody.innerHTML = active.slice(0, 20).map((h, idx) => {
      let rankHtml = `#${idx + 1}`;
      if (!ceoAssigned && h.addr !== state.owner) {
        rankHtml = `<span class="badge badge-ceo">CEO</span>`;
        ceoAssigned = true;
      }
      return `
        <tr>
          <td class="mono">${rankHtml}</td>
          <td>
            <button class="addr-link" data-addr="${h.addr}">${escapeHtml(shortAddr(h.addr))}</button>
            <a href="${cfg.ETHERSCAN_BASE}/address/${h.addr}" target="_blank" rel="noopener">↗</a>
          </td>
          <td class="right mono text-success">${fmtBoil(h.bal, 2)} ${escapeHtml(state.symbol)}</td>
        </tr>
      `;
    }).join("");
  }

  async function inspectQuery(rawQuery) {
    const q = rawQuery.trim();
    if (!q) return;

    const panel = $("inspector");
    const title = $("inspector-title");
    const body = $("inspector-body");
    panel.classList.remove("hidden");
    body.innerHTML = `<div class="muted">Querying Ethereum Sepolia...</div>`;

    if (ethers.isAddress(q)) {
      title.textContent = `Wallet Inspector`;
      try {
        const [boilBal, ethBal, nonce] = await Promise.all([
          contract.balanceOf(q),
          provider.getBalance(q),
          provider.getTransactionCount(q)
        ]);
        const label = state.labels[q.toLowerCase()] || "Player Wallet";
        const related = state.recentTransfers
          .filter((t) => t.from.toLowerCase() === q.toLowerCase() || t.to.toLowerCase() === q.toLowerCase())
          .slice(0, 8);

        const relatedHtml = related.length
          ? `<div style="margin-top:14px"><strong>Recent ${escapeHtml(state.symbol)} Activity:</strong><ul style="margin:6px 0 0;padding-left:18px">` +
            related.map((t) =>
              `<li class="mono" style="margin-bottom:4px">
                <span class="badge badge-${t.kind.toLowerCase()}">${t.kind}</span>
                ${fmtBoil(t.value, 4)} ${escapeHtml(state.symbol)}
                (${escapeHtml(shortAddr(t.from))} → ${escapeHtml(shortAddr(t.to))})
                <a href="${cfg.ETHERSCAN_BASE}/tx/${t.txHash}" target="_blank" rel="noopener">Etherscan ↗</a>
              </li>`
            ).join("") + `</ul></div>`
          : `<div class="muted" style="margin-top:10px">No recent ${escapeHtml(state.symbol)} transfers in the scanned window.</div>`;

        body.innerHTML = `
          <div class="kv-grid">
            <div class="kv-key">Address</div>
            <div class="mono">${escapeHtml(q)} <a href="${cfg.ETHERSCAN_BASE}/address/${q}" target="_blank" rel="noopener">Etherscan ↗</a></div>
            <div class="kv-key">Label</div>
            <div>${escapeHtml(label)}</div>
            <div class="kv-key">${escapeHtml(state.symbol)} Balance</div>
            <div class="mono text-success"><strong>${fmtBoil(boilBal, 4)} ${escapeHtml(state.symbol)}</strong></div>
            <div class="kv-key">Sepolia ETH (Gas)</div>
            <div class="mono">${Number(ethers.formatEther(ethBal)).toFixed(6)} Sepolia ETH</div>
            <div class="kv-key">Transactions Sent</div>
            <div class="mono">${nonce}</div>
          </div>
          ${relatedHtml}
        `;
      } catch (err) {
        body.innerHTML = `<div class="text-danger">Failed to load wallet: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
      title.textContent = `Transaction Inspector`;
      try {
        const [tx, receipt] = await Promise.all([
          provider.getTransaction(q),
          provider.getTransactionReceipt(q)
        ]);
        if (!tx) {
          body.innerHTML = `<div class="text-danger">Transaction not found on Ethereum Sepolia.</div>`;
          return;
        }
        const statusHtml = !receipt
          ? `<span class="badge badge-whale">PENDING</span>`
          : receipt.status === 1
            ? `<span class="badge badge-mint">CONFIRMED</span>`
            : `<span class="badge badge-burn">REVERTED</span>`;

        body.innerHTML = `
          <div class="kv-grid">
            <div class="kv-key">Tx Hash</div>
            <div class="mono">${escapeHtml(q)} <a href="${cfg.ETHERSCAN_BASE}/tx/${q}" target="_blank" rel="noopener">Etherscan ↗</a></div>
            <div class="kv-key">Status</div>
            <div>${statusHtml}</div>
            <div class="kv-key">Block</div>
            <div class="mono">${receipt ? "#" + receipt.blockNumber : "Pending"}</div>
            <div class="kv-key">From</div>
            <div class="mono">${escapeHtml(tx.from)}</div>
            <div class="kv-key">To</div>
            <div class="mono">${escapeHtml(tx.to || "(Contract Creation)")}</div>
            <div class="kv-key">ETH Value</div>
            <div class="mono">${ethers.formatEther(tx.value)} Sepolia ETH</div>
            <div class="kv-key">Gas Used</div>
            <div class="mono">${receipt ? receipt.gasUsed.toLocaleString() : "—"}</div>
          </div>
        `;
      } catch (err) {
        body.innerHTML = `<div class="text-danger">Failed to load transaction: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    title.textContent = "Invalid Search";
    body.innerHTML = `<div class="text-danger">Enter a valid 0x wallet address (42 chars) or 0x transaction hash (66 chars).</div>`;
  }

  async function addToMetaMask() {
    if (!window.ethereum) {
      alert("MetaMask (or a Web3 wallet extension) was not detected in this browser.");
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

  // Wire UI listeners
  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    inspectQuery($("search-input").value);
  });

  $("btn-close-inspector").addEventListener("click", () => {
    $("inspector").classList.add("hidden");
  });

  $("btn-refresh").addEventListener("click", () => refreshAll());
  $("btn-metamask").addEventListener("click", () => addToMetaMask());

  $("btn-copy-contract").addEventListener("click", async () => {
    await navigator.clipboard.writeText(CONTRACT_ADDRESS);
    $("btn-copy-contract").textContent = "Copied!";
    setTimeout(() => ($("btn-copy-contract").textContent = "Copy"), 1500);
  });

  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest(".addr-link");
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

  refreshAll();
  setInterval(refreshAll, 20000);
})();
