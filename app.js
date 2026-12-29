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
    "function transfer(address to, uint256 amount) returns (bool)",
    "function adminBurn(address target, uint256 bps)",
    "function mcUsername(address) view returns (string)",
    "function nextLoanId() view returns (uint256)",
    "function loans(uint256) view returns (uint256 id, address lender, address borrower, uint256 principal, uint256 totalOwed, uint256 interestBps, uint256 durationSeconds, uint256 dueAt, uint8 status)",
    "function loansRepaidCount(address) view returns (uint256)",
    "function loansDefaultedCount(address) view returns (uint256)",
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event ServerMint(address indexed to, uint256 amount, string reason)",
    "event VillagerBribed(address indexed briber, address indexed recipient, uint256 amount)",
    "event AdminBurn(address indexed target, uint256 burnedAmount)",
    "event UsernameRegistered(address indexed account, string username)",
    "event TrashArtifactCertified(uint256 indexed id, address indexed minter, string itemName, string note)",
    "event DocumentNotarized(uint256 indexed id, address indexed signer, string title, bytes32 indexed docHash)",
    "event LoanOffered(uint256 indexed id, address indexed lender, address indexed borrower, uint256 principal, uint256 totalOwed, uint256 interestBps, uint256 durationSeconds)",
    "event LoanAccepted(uint256 indexed id, address indexed lender, address indexed borrower, uint256 principal, uint256 totalOwed, uint256 dueAt)",
    "event LoanRepaid(uint256 indexed id, address indexed lender, address indexed borrower, uint256 totalPaid)",
    "event LoanDefaulted(uint256 indexed id, address indexed lender, address indexed borrower, uint256 totalOwed, uint256 seizedAmount)",
    "event LoanForgiven(uint256 indexed id, address indexed lender, address indexed borrower)",
    "event LoanCancelled(uint256 indexed id, address indexed lender)",
    "event VaultLocked(uint256 indexed id, address indexed depositor, uint256 amount, uint256 unlockAt)",
    "event VaultClaimed(uint256 indexed id, address indexed depositor, uint256 amount)",
    "event VaultBrokenEarly(uint256 indexed id, address indexed depositor, uint256 payout, uint256 penalty)",
    "event InvoiceCreated(uint256 indexed id, address indexed issuer, address indexed payer, uint256 amount, string memo)",
    "event InvoicePaid(uint256 indexed id, address indexed issuer, address indexed payer, uint256 amount)",
    "event InvoiceCancelled(uint256 indexed id, address indexed issuer)"
  ];

  const provider = new ethers.JsonRpcProvider(cfg.RPC_URL);
  const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);
  let pendingTxPollTimer = null;

  function clearPendingTxPoll() {
    if (pendingTxPollTimer) {
      clearTimeout(pendingTxPollTimer);
      pendingTxPollTimer = null;
    }
  }

  const state = {
    symbol: "BOIL",
    decimals: 18,
    logoUrl: cfg.FALLBACK_LOGO_URL,
    owner: null,
    totalSupply: 0n,
    recentTransfers: [],
    artifacts: [],
    loans: [],
    docHashes: new Map(),
    activeFilter: "ALL",
    blockTimestamps: new Map(),
    nameToAddr: new Map(),
    labels: {
      [DEAD_ADDRESS]: "Null: 0x000…dEaD",
      [ZERO_ADDRESS]: "Null: 0x000…0000"
    }
  };

  const $ = (id) => document.getElementById(id);

  // Theme toggle (classic light default, optional clean dark mode)
  function applyTheme(theme) {
    if (theme === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
      $("btn-theme").textContent = "Light";
    } else {
      document.documentElement.removeAttribute("data-theme");
      $("btn-theme").textContent = "Dark";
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
    return addr.slice(0, 8) + "…" + addr.slice(-6);
  }

  function shortHash(hash) {
    if (!hash) return "—";
    return hash.slice(0, 14) + "…";
  }

  function fmtBoil(rawWei, maxFrac = 2) {
    const num = Number(ethers.formatUnits(rawWei, state.decimals));
    if (!Number.isFinite(num)) return ethers.formatUnits(rawWei, state.decimals);
    return num.toLocaleString(undefined, { maximumFractionDigits: maxFrac });
  }

  function fmtAge(timestampSec) {
    if (!timestampSec) return "—";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(timestampSec));
    if (diff < 60) return `${diff} secs ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)} mins ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} hrs ago`;
    return `${Math.floor(diff / 86400)} days ago`;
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

  // Main view switching (Token Tracker vs Address/Tx Detail page)
  function showTokenView() {
    clearPendingTxPoll();
    $("detail-view").classList.add("hidden");
    $("token-view").classList.remove("hidden");
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  function switchMainTab(tabName) {
    document.querySelectorAll(".main-tab").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    const target = $(`tab-${tabName}`);
    if (target) target.classList.remove("hidden");
  }

  async function refreshAll() {
    $("contract-addr").textContent = CONTRACT_ADDRESS;
    $("link-etherscan-token").href = `${cfg.ETHERSCAN_BASE}/token/${CONTRACT_ADDRESS}`;

    try {
      const [blockNumber, feeData, symbol, decimals, totalSupply] = await Promise.all([
        provider.getBlockNumber(),
        provider.getFeeData().catch(() => null),
        contract.symbol().catch(() => "BOIL"),
        contract.decimals().catch(() => 18n),
        contract.totalSupply()
      ]);

      state.symbol = symbol;
      state.decimals = Number(decimals);
      state.totalSupply = totalSupply;

      $("util-block").textContent = `#${blockNumber.toLocaleString()}`;
      $("util-block").href = `${cfg.ETHERSCAN_BASE}/block/${blockNumber}`;
      if (feeData && feeData.gasPrice) {
        const gwei = Number(ethers.formatUnits(feeData.gasPrice, "gwei"));
        $("util-gas").textContent = `${gwei < 0.01 ? "<0.01" : gwei.toFixed(2)} Gwei`;
      }

      $("stat-supply").textContent = `${fmtBoil(totalSupply, 2)} ${state.symbol}`;

      let treasuryBal = 0n;
      try {
        const ownerAddr = await contract.owner();
        state.owner = ownerAddr.toLowerCase();
        state.labels[state.owner] = "Treasury (Owner)";
        treasuryBal = await contract.balanceOf(ownerAddr);
      } catch (_) {}
      $("stat-treasury").textContent = `${fmtBoil(treasuryBal, 2)} ${state.symbol}`;

      try {
        const logo = await contract.tokenLogoURI();
        if (logo && logo.startsWith("http")) {
          state.logoUrl = logo.replace(".webp", ".png");
          $("token-logo").src = state.logoUrl;
          $("nav-logo").src = state.logoUrl;
        }
      } catch (_) {}

      try {
        const taxBps = await contract.transferTaxBps();
        $("stat-tax").textContent = `${(Number(taxBps) / 100).toFixed(1)}%`;
      } catch (_) {
        $("stat-tax").textContent = "0%";
      }

      const fromBlock = Math.max(cfg.DEPLOY_BLOCK || 0, blockNumber - 80000);
      const [transfers, bribes, mints, usernames, artifactLogs, docLogs] = await Promise.all([
        queryLogsChunked(contract.filters.Transfer(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.VillagerBribed(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.ServerMint(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.UsernameRegistered(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.TrashArtifactCertified(), fromBlock, blockNumber),
        queryLogsChunked(contract.filters.DocumentNotarized(), fromBlock, blockNumber)
      ]);

      // Map on-chain Minecraft usernames -> labels & reverse lookup for search
      for (const u of usernames) {
        const acct = u.args.account.toLowerCase();
        const uname = u.args.username;
        if (uname) {
          state.labels[acct] = uname;
          state.nameToAddr.set(uname.toLowerCase(), u.args.account);
        }
      }

      state.docHashes.clear();
      for (const d of docLogs) {
        state.docHashes.set(Number(d.args.id), d.args.docHash);
      }

      state.artifacts = artifactLogs
        .map((a) => {
          const id = Number(a.args.id);
          return {
            id,
            minter: a.args.minter,
            itemName: a.args.itemName,
            note: a.args.note || "",
            docHash: state.docHashes.get(id) || "",
            txHash: a.transactionHash,
            blockNumber: a.blockNumber
          };
        })
        .reverse();

      // Load recent on-chain P2P loans (if contract supports v1.2)
      state.loans = [];
      try {
        const nextLoan = Number(await contract.nextLoanId());
        if (nextLoan > 0) {
          const startId = Math.max(1, nextLoan - 29);
          const ids = [];
          for (let id = nextLoan; id >= startId; id--) ids.push(id);
          const fetched = await Promise.all(
            ids.map((id) => contract.loans(id).catch(() => null))
          );
          state.loans = fetched
            .filter((l) => l && Number(l.id) > 0)
            .map((l) => ({
              id: Number(l.id),
              lender: l.lender,
              borrower: l.borrower,
              principal: l.principal,
              totalOwed: l.totalOwed,
              interestBps: Number(l.interestBps),
              durationSeconds: Number(l.durationSeconds),
              dueAt: Number(l.dueAt),
              status: Number(l.status)
            }));
        }
      } catch (_) {}

      // Bribes are hidden from the public BoilerScan ledger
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

          return {
            kind,
            reason: mintReasonMap.get(lowerHash) || "",
            txHash,
            from,
            to,
            value,
            blockNumber: log.blockNumber
          };
        })
        .reverse();

      $("stat-transfers").textContent = state.recentTransfers.length.toLocaleString();

      const blocksNeeded = [
        ...state.recentTransfers.slice(0, 40).map((t) => t.blockNumber),
        ...state.artifacts.slice(0, 40).map((a) => a.blockNumber)
      ];
      await fetchBlockTimestamps(blocksNeeded);
      renderTransfers();
      renderLoans();
      renderArtifacts();
      await renderHolders(transfers);

      $("tx-status").textContent = `Showing latest ${Math.min(40, state.recentTransfers.length)} of ${state.recentTransfers.length} transfers`;
      $("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      console.error("BoilerScan sync error:", err);
      $("tx-status").textContent = `RPC error: ${err.message || err}`;
    }
  }

  function renderTransfers() {
    const tbody = $("tx-tbody");
    const filtered = state.activeFilter === "ALL"
      ? state.recentTransfers
      : state.recentTransfers.filter((t) => t.kind === state.activeFilter);

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty">No matching transfers found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.slice(0, 40).map((t) => {
      const pillClass =
        t.kind === "MINT" ? "method-pill method-mint" :
        t.kind === "BURN" ? "method-pill method-burn" : "method-pill";
      const label = t.kind === "MINT" ? "Mint" : (t.kind === "BURN" ? "Burn" : "Transfer");
      const reasonSub = t.reason ? `<div class="reason-sub">${escapeHtml(t.reason)}</div>` : "";
      const age = fmtAge(state.blockTimestamps.get(t.blockNumber));

      return `
        <tr>
          <td class="mono">
            <button class="link-btn" data-tx="${t.txHash}">${shortHash(t.txHash)}</button>
          </td>
          <td><span class="${pillClass}">${label}</span>${reasonSub}</td>
          <td class="mono"><a href="${cfg.ETHERSCAN_BASE}/block/${t.blockNumber}" target="_blank" rel="noopener">${t.blockNumber}</a></td>
          <td class="muted">${age}</td>
          <td class="mono"><button class="link-btn" data-addr="${t.from}" title="${t.from}">${escapeHtml(shortAddr(t.from))}</button></td>
          <td><span class="dir-arrow">&rarr;</span></td>
          <td class="mono"><button class="link-btn" data-addr="${t.to}" title="${t.to}">${escapeHtml(shortAddr(t.to))}</button></td>
          <td class="right mono">${fmtBoil(t.value, 4)}</td>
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

    $("stat-holders").textContent = active.length.toLocaleString();
    $("holders-status").textContent = `A total of ${active.length} token holder${active.length === 1 ? "" : "s"}`;

    const tbody = $("holders-tbody");
    if (!active.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty">No holders found.</td></tr>`;
      return;
    }

    let ceoAssigned = false;
    tbody.innerHTML = active.slice(0, 50).map((h, idx) => {
      let rankHtml = `${idx + 1}`;
      if (!ceoAssigned && h.addr !== state.owner) {
        rankHtml = `${idx + 1} <span class="ceo-badge">CEO</span>`;
        ceoAssigned = true;
      }
      const pctNum = state.totalSupply > 0n
        ? Number((h.bal * 10000n) / state.totalSupply) / 100
        : 0;

      return `
        <tr>
          <td class="mono">${rankHtml}</td>
          <td class="mono">
            <button class="link-btn" data-addr="${h.addr}">${escapeHtml(shortAddr(h.addr))}</button>
            <a class="inline-action" href="${cfg.ETHERSCAN_BASE}/address/${h.addr}" target="_blank" rel="noopener">↗</a>
          </td>
          <td class="right mono">${fmtBoil(h.bal, 4)}</td>
          <td class="right mono">
            <div class="pct-wrap">
              <span>${pctNum.toFixed(2)}%</span>
              <div class="pct-track"><div class="pct-fill" style="width:${Math.min(100, pctNum)}%"></div></div>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  }

  function renderLoans() {
    const tbody = $("loans-tbody");
    const status = $("loans-status");
    if (!tbody) return;
    if (!state.loans.length) {
      status.textContent = "On-chain P2P loans (/boil loan)";
      tbody.innerHTML = `<tr><td colspan="6" class="empty">No on-chain loans yet. Offer one with /boil loan offer in-game!</td></tr>`;
      return;
    }
    status.textContent = `Showing ${state.loans.length} recent loan${state.loans.length === 1 ? "" : "s"}`;
    const nowSec = Math.floor(Date.now() / 1000);
    tbody.innerHTML = state.loans.map((l) => {
      const pct = (l.interestBps / 100).toFixed(0) + "%";
      let badgeClass = "method-pill";
      let badgeText = "Unknown";
      if (l.status === 0) {
        badgeText = "Pending";
      } else if (l.status === 1) {
        if (nowSec > l.dueAt) {
          badgeClass = "method-pill method-burn";
          badgeText = "Overdue";
        } else {
          const hrs = Math.max(1, Math.ceil((l.dueAt - nowSec) / 3600));
          badgeText = `Active (${hrs}h left)`;
        }
      } else if (l.status === 2) {
        badgeClass = "method-pill method-mint";
        badgeText = "Repaid";
      } else if (l.status === 3) {
        badgeClass = "method-pill method-burn";
        badgeText = "Defaulted";
      } else if (l.status === 4) {
        badgeText = "Cancelled";
      } else if (l.status === 5) {
        badgeClass = "method-pill method-mint";
        badgeText = "Forgiven";
      }

      return `
        <tr>
          <td class="mono">#${l.id}</td>
          <td class="mono"><button class="link-btn" data-addr="${l.lender}" title="${l.lender}">${escapeHtml(shortAddr(l.lender))}</button></td>
          <td class="mono"><button class="link-btn" data-addr="${l.borrower}" title="${l.borrower}">${escapeHtml(shortAddr(l.borrower))}</button></td>
          <td class="right mono">${fmtBoil(l.principal, 2)} &rarr; <strong>${fmtBoil(l.totalOwed, 2)}</strong> ${escapeHtml(state.symbol)}</td>
          <td class="right mono">${pct}</td>
          <td><span class="${badgeClass}">${badgeText}</span></td>
        </tr>
      `;
    }).join("");
  }

  function renderArtifacts() {
    const tbody = $("artifacts-tbody");
    const status = $("artifacts-status");
    if (!tbody) return;
    if (!state.artifacts.length) {
      status.textContent = "Certified on-chain Minecraft items & notarized books (/boil certify)";
      tbody.innerHTML = `<tr><td colspan="6" class="empty">No certified artifacts yet. Hold an item or Written Book and run /boil certify in-game!</td></tr>`;
      return;
    }
    status.textContent = `A total of ${state.artifacts.length} certified artifact${state.artifacts.length === 1 ? "" : "s"}`;
    tbody.innerHTML = state.artifacts.slice(0, 50).map((a) => {
      const age = fmtAge(state.blockTimestamps.get(a.blockNumber));
      const docTag = a.docHash
        ? ` <span class="method-pill method-mint" title="Document Hash: ${escapeHtml(a.docHash)}">Document</span>`
        : "";
      return `
        <tr>
          <td class="mono">#${a.id}</td>
          <td><strong>${escapeHtml(a.itemName)}</strong>${docTag}</td>
          <td class="mono"><button class="link-btn" data-addr="${a.minter}" title="${a.minter}">${escapeHtml(shortAddr(a.minter))}</button></td>
          <td class="muted">${a.note ? escapeHtml(a.note) : "—"}</td>
          <td class="mono"><button class="link-btn" data-tx="${a.txHash}">${shortHash(a.txHash)}</button></td>
          <td class="muted">${age}</td>
        </tr>
      `;
    }).join("");
  }

  function computeCreditRating(repaid, defaulted) {
    if (defaulted >= 2) return "F (Serial Defaulter)";
    if (defaulted === 1) return "D (Defaulted)";
    if (repaid >= 5) return "AAA (Prime)";
    if (repaid >= 2) return "AA (Trusted)";
    if (repaid === 1) return "A (Good)";
    return "NR (Unrated)";
  }

  async function inspectQuery(rawQuery, updateHash = true) {
    clearPendingTxPoll();
    let q = rawQuery.trim();
    if (!q) return;

    // Allow searching directly by registered Minecraft username
    if (!ethers.isAddress(q) && !/^0x[0-9a-fA-F]{64}$/.test(q)) {
      const resolved = state.nameToAddr.get(q.toLowerCase());
      if (resolved) {
        q = resolved;
      }
    }

    $("token-view").classList.add("hidden");
    $("detail-view").classList.remove("hidden");
    const title = $("detail-title");
    const body = $("detail-body");
    body.innerHTML = `<div class="muted">Loading from Sepolia…</div>`;

    if (ethers.isAddress(q)) {
      if (updateHash) history.replaceState(null, "", `#address/${q}`);
      title.textContent = `Address ${shortAddr(q)}`;
      try {
        const [boilBal, ethBal, nonce, onChainName, repaidCount, defaultedCount] = await Promise.all([
          contract.balanceOf(q),
          provider.getBalance(q),
          provider.getTransactionCount(q),
          contract.mcUsername(q).catch(() => ""),
          contract.loansRepaidCount(q).catch(() => 0n),
          contract.loansDefaultedCount(q).catch(() => 0n)
        ]);
        if (onChainName) {
          state.labels[q.toLowerCase()] = onChainName;
          title.textContent = `${onChainName} (${q.slice(0, 8)}…${q.slice(-4)})`;
        }
        const related = state.recentTransfers
          .filter((t) => t.from.toLowerCase() === q.toLowerCase() || t.to.toLowerCase() === q.toLowerCase())
          .slice(0, 15);

        const relatedHtml = related.length
          ? `<h3 style="margin:18px 0 8px;font-size:14px">Token Transfers</h3>
             <div class="table-wrap"><table class="data-table">
               <thead><tr><th>Txn Hash</th><th>Method</th><th>From</th><th></th><th>To</th><th class="right">Quantity</th></tr></thead>
               <tbody>` +
            related.map((t) => `
              <tr>
                <td class="mono"><button class="link-btn" data-tx="${t.txHash}">${shortHash(t.txHash)}</button></td>
                <td><span class="method-pill">${t.kind}</span></td>
                <td class="mono"><button class="link-btn" data-addr="${t.from}">${escapeHtml(shortAddr(t.from))}</button></td>
                <td><span class="dir-arrow">&rarr;</span></td>
                <td class="mono"><button class="link-btn" data-addr="${t.to}">${escapeHtml(shortAddr(t.to))}</button></td>
                <td class="right mono">${fmtBoil(t.value, 4)}</td>
              </tr>`).join("") + `</tbody></table></div>`
          : `<div class="muted" style="margin-top:14px">No recent ${escapeHtml(state.symbol)} transfers found.</div>`;

        const nameRow = onChainName
          ? `<tr><td class="detail-k">Minecraft Player:</td><td class="detail-v"><strong>${escapeHtml(onChainName)}</strong></td></tr>`
          : "";
        const repaidNum = Number(repaidCount);
        const defaultedNum = Number(defaultedCount);
        const creditRow = (repaidNum > 0 || defaultedNum > 0)
          ? `<tr><td class="detail-k">Credit Score:</td><td class="detail-v"><span class="method-pill ${defaultedNum > 0 ? "method-burn" : "method-mint"}">${computeCreditRating(repaidNum, defaultedNum)}</span> <span class="muted">(${repaidNum} repaid, ${defaultedNum} defaulted)</span></td></tr>`
          : "";

        body.innerHTML = `
          <table class="detail-table">
            ${nameRow}
            ${creditRow}
            <tr><td class="detail-k">Address:</td><td class="detail-v mono">${escapeHtml(q)} <a class="inline-action" href="${cfg.ETHERSCAN_BASE}/address/${q}" target="_blank" rel="noopener">View on Etherscan ↗</a></td></tr>
            <tr><td class="detail-k">${escapeHtml(state.symbol)} Balance:</td><td class="detail-v mono"><strong>${fmtBoil(boilBal, 4)} ${escapeHtml(state.symbol)}</strong></td></tr>
            <tr><td class="detail-k">Sepolia ETH Balance:</td><td class="detail-v mono">${Number(ethers.formatEther(ethBal)).toFixed(6)} ETH</td></tr>
            <tr><td class="detail-k">Nonce:</td><td class="detail-v mono">${nonce}</td></tr>
          </table>
          ${relatedHtml}
        `;
      } catch (err) {
        body.innerHTML = `<div style="color:var(--danger)">Error: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
      if (updateHash) history.replaceState(null, "", `#tx/${q}`);
      title.textContent = "Transaction Details";
      try {
        const [tx, receipt, currentBlock] = await Promise.all([
          provider.getTransaction(q),
          provider.getTransactionReceipt(q),
          provider.getBlockNumber().catch(() => null)
        ]);
        if (!tx && !receipt) {
          body.innerHTML = `<div style="color:var(--danger)">Transaction not found on Ethereum Sepolia (it may still be propagating — rechecking…).</div>`;
          pendingTxPollTimer = setTimeout(() => inspectQuery(q, false), 3000);
          return;
        }

        let blockTimestamp = null;
        if (receipt && receipt.blockNumber) {
          try {
            const blk = await provider.getBlock(receipt.blockNumber);
            if (blk) blockTimestamp = blk.timestamp;
          } catch (_) {}
        }

        const confirmations = receipt && currentBlock && currentBlock >= receipt.blockNumber
          ? (currentBlock - receipt.blockNumber + 1)
          : 0;

        let statusHtml;
        if (!receipt) {
          statusHtml = `<span class="method-pill">Pending — waiting for Sepolia block…</span>`;
        } else if (receipt.status === 1) {
          statusHtml = `<span class="method-pill method-mint">Success</span> <span class="muted">(${confirmations.toLocaleString()} block confirmation${confirmations === 1 ? "" : "s"})</span>`;
        } else {
          statusHtml = `<span class="method-pill method-burn">Failed (Reverted)</span> <span class="muted">Transaction reverted on-chain — no tokens were moved.</span>`;
        }

        // Decode BoilerCoin contract events from the confirmed receipt (keeping bribes discreet)
        const decodedLines = [];
        if (receipt && receipt.status === 1 && Array.isArray(receipt.logs)) {
          const parsedLogs = [];
          let isBribeTx = false;
          for (const log of receipt.logs) {
            if (log.address.toLowerCase() !== CONTRACT_ADDRESS.toLowerCase()) continue;
            try {
              const parsed = contract.interface.parseLog(log);
              if (!parsed) continue;
              if (parsed.name === "VillagerBribed") {
                isBribeTx = true;
              }
              parsedLogs.push(parsed);
            } catch (_) {}
          }

          if (!isBribeTx) {
            for (const p of parsedLogs) {
              if (p.name === "Transfer") {
                const from = p.args.from;
                const to = p.args.to;
                const amt = fmtBoil(p.args.value, 4);
                decodedLines.push(
                  `Transfer <strong>${amt} ${escapeHtml(state.symbol)}</strong> from <button class="link-btn" data-addr="${from}">${escapeHtml(shortAddr(from))}</button> &rarr; <button class="link-btn" data-addr="${to}">${escapeHtml(shortAddr(to))}</button>`
                );
              } else if (p.name === "DocumentNotarized") {
                decodedLines.push(
                  `Notarized Document #${Number(p.args.id)}: <strong>${escapeHtml(p.args.title)}</strong> (hash <code>${shortHash(p.args.docHash)}</code>)`
                );
              } else if (p.name === "TrashArtifactCertified") {
                decodedLines.push(
                  `Certified Artifact #${Number(p.args.id)}: <strong>${escapeHtml(p.args.itemName)}</strong>${p.args.note ? ` — "${escapeHtml(p.args.note)}"` : ""}`
                );
              } else if (p.name === "LoanOffered") {
                decodedLines.push(
                  `Loan #${Number(p.args.id)} Offered: <strong>${fmtBoil(p.args.principal, 2)} &rarr; ${fmtBoil(p.args.totalOwed, 2)} ${escapeHtml(state.symbol)}</strong> (${(Number(p.args.interestBps) / 100).toFixed(0)}% interest)`
                );
              } else if (p.name === "LoanAccepted") {
                decodedLines.push(
                  `Loan #${Number(p.args.id)} Accepted by <button class="link-btn" data-addr="${p.args.borrower}">${escapeHtml(shortAddr(p.args.borrower))}</button>`
                );
              } else if (p.name === "LoanRepaid") {
                decodedLines.push(
                  `Loan #${Number(p.args.id)} Repaid: <strong>${fmtBoil(p.args.totalPaid, 2)} ${escapeHtml(state.symbol)}</strong>`
                );
              } else if (p.name === "LoanDefaulted") {
                decodedLines.push(
                  `Loan #${Number(p.args.id)} Defaulted — Garnished <strong>${fmtBoil(p.args.seizedAmount, 2)}</strong> / ${fmtBoil(p.args.totalOwed, 2)} ${escapeHtml(state.symbol)}`
                );
              } else if (p.name === "LoanForgiven") {
                decodedLines.push(`Loan #${Number(p.args.id)} Forgiven by Lender`);
              } else if (p.name === "VaultLocked") {
                decodedLines.push(`Savings Vault #${Number(p.args.id)} Locked: <strong>${fmtBoil(p.args.amount, 2)} ${escapeHtml(state.symbol)}</strong>`);
              } else if (p.name === "VaultClaimed") {
                decodedLines.push(`Savings Vault #${Number(p.args.id)} Claimed: <strong>${fmtBoil(p.args.amount, 2)} ${escapeHtml(state.symbol)}</strong>`);
              } else if (p.name === "VaultBrokenEarly") {
                decodedLines.push(`Savings Vault #${Number(p.args.id)} Broken Early: returned <strong>${fmtBoil(p.args.payout, 2)}</strong>, 10% penalty <strong>${fmtBoil(p.args.penalty, 2)} ${escapeHtml(state.symbol)}</strong>`);
              } else if (p.name === "InvoiceCreated") {
                decodedLines.push(`Invoice #${Number(p.args.id)} Issued: <strong>${fmtBoil(p.args.amount, 2)} ${escapeHtml(state.symbol)}</strong>${p.args.memo ? ` — "${escapeHtml(p.args.memo)}"` : ""}`);
              } else if (p.name === "InvoicePaid") {
                decodedLines.push(`Invoice #${Number(p.args.id)} Paid: <strong>${fmtBoil(p.args.amount, 2)} ${escapeHtml(state.symbol)}</strong>`);
              }
            }
          }
        }

        const feeWei = receipt && receipt.gasUsed && (receipt.gasPrice || tx?.gasPrice)
          ? receipt.gasUsed * (receipt.gasPrice || tx.gasPrice)
          : null;
        const feeRow = feeWei !== null
          ? `<tr><td class="detail-k">Transaction Fee:</td><td class="detail-v mono">${Number(ethers.formatEther(feeWei)).toFixed(7)} Sepolia ETH</td></tr>`
          : "";
        const timeRow = blockTimestamp
          ? `<tr><td class="detail-k">Timestamp:</td><td class="detail-v">${fmtAge(blockTimestamp)} <span class="muted">(${new Date(blockTimestamp * 1000).toLocaleString()})</span></td></tr>`
          : "";
        const actionsRow = decodedLines.length
          ? `<tr><td class="detail-k">Confirmed Actions:</td><td class="detail-v">${decodedLines.map((l) => `<div style="margin:2px 0">${l}</div>`).join("")}</td></tr>`
          : "";

        const fromAddr = tx ? tx.from : receipt.from;
        const toAddr = tx ? tx.to : receipt.to;
        const valueEth = tx ? ethers.formatEther(tx.value) : "0";

        body.innerHTML = `
          <table class="detail-table">
            <tr><td class="detail-k">Transaction Hash:</td><td class="detail-v mono">${escapeHtml(q)} <a class="inline-action" href="${cfg.ETHERSCAN_BASE}/tx/${q}" target="_blank" rel="noopener">View on Etherscan ↗</a></td></tr>
            <tr><td class="detail-k">Status:</td><td class="detail-v">${statusHtml}</td></tr>
            <tr><td class="detail-k">Block:</td><td class="detail-v mono">${receipt ? `<a href="${cfg.ETHERSCAN_BASE}/block/${receipt.blockNumber}" target="_blank" rel="noopener">${receipt.blockNumber}</a>` : "Pending"}</td></tr>
            ${timeRow}
            ${actionsRow}
            <tr><td class="detail-k">From:</td><td class="detail-v mono"><button class="link-btn" data-addr="${fromAddr}">${escapeHtml(shortAddr(fromAddr))}</button> <span class="muted">(${escapeHtml(fromAddr)})</span></td></tr>
            <tr><td class="detail-k">To:</td><td class="detail-v mono">${toAddr ? `<button class="link-btn" data-addr="${toAddr}">${escapeHtml(shortAddr(toAddr))}</button> <span class="muted">(${escapeHtml(toAddr)})</span>` : "(Contract Creation)"}</td></tr>
            <tr><td class="detail-k">Value:</td><td class="detail-v mono">${valueEth} Sepolia ETH</td></tr>
            <tr><td class="detail-k">Gas Used:</td><td class="detail-v mono">${receipt ? receipt.gasUsed.toLocaleString() : "—"}</td></tr>
            ${feeRow}
          </table>
        `;

        // Auto-poll every 3s while pending until included in a Sepolia block
        if (!receipt) {
          pendingTxPollTimer = setTimeout(() => inspectQuery(q, false), 3000);
        }
      } catch (err) {
        body.innerHTML = `<div style="color:var(--danger)">Error: ${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    title.textContent = "Search";
    body.innerHTML = `<div style="color:var(--danger)">Enter a valid 0x address (42 chars) or 0x transaction hash (66 chars).</div>`;
  }

  async function addToMetaMask() {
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

  // ---- Write Contract tab (strictly local in browser RAM) ----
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
      if (isOwner) roles.push("Owner");
      else {
        if (isMinter) roles.push("Minter");
        if (isBurner) roles.push("Burner");
      }
      const roleStr = roles.length ? roles.join(" + ") : "Read-only";
      $("auth-wallet-bar").textContent = `Connected: ${addr} (${roleStr}) | ${Number(ethers.formatEther(ethBal)).toFixed(5)} Sepolia ETH`;

      try {
        const cap = await contract.dailyMintLimit();
        $("auth-current-limit").textContent = `Current dailyMintLimit: ${fmtBoil(cap, 2)} ${state.symbol} / 24h`;
      } catch (_) {
        $("auth-current-limit").textContent = "Current dailyMintLimit: (not on v1 contract)";
      }
    } catch (err) {
      authLog(`<span style="color:var(--danger)">Status check failed: ${escapeHtml(err.message)}</span>`);
    }
  }

  function showConnectedSigner() {
    $("auth-unlock-box").classList.add("hidden");
    $("auth-connected-bar").classList.remove("hidden");
    $("auth-key-input").value = "";
    refreshAuthorityStatus();
  }

  function disconnectSigner() {
    activeSigner = null;
    $("auth-key-input").value = "";
    $("auth-connected-bar").classList.add("hidden");
    $("auth-unlock-box").classList.remove("hidden");
    authLog("");
  }

  async function runSignedTx(label, fn) {
    if (!activeSigner) {
      authLog(`<span style="color:var(--danger)">Connect a private key or MetaMask above first.</span>`);
      return;
    }
    try {
      authLog(`Sending ${escapeHtml(label)}…`);
      const writable = contract.connect(activeSigner);
      const tx = await fn(writable);
      authLog(`Pending in mempool (${escapeHtml(label)}) — waiting for Sepolia block… <button class="link-btn" data-tx="${tx.hash}">${shortHash(tx.hash)}</button>`);
      const receipt = await tx.wait(1);
      if (!receipt || receipt.status !== 1) {
        authLog(`<span style="color:var(--danger)">Reverted on-chain: ${escapeHtml(label)}</span> — <button class="link-btn" data-tx="${tx.hash}">${shortHash(tx.hash)}</button>`);
        return;
      }
      authLog(`<span style="color:var(--ok)">Confirmed in block #${receipt.blockNumber}: ${escapeHtml(label)}</span> — <button class="link-btn" data-tx="${tx.hash}">${shortHash(tx.hash)}</button>`);
      refreshAll();
      refreshAuthorityStatus();
    } catch (err) {
      const msg = err.shortMessage || err.reason || err.message || String(err);
      authLog(`<span style="color:var(--danger)">Error (${escapeHtml(label)}): ${escapeHtml(msg)}</span>`);
    }
  }

  // Wire listeners
  $("brand-home").addEventListener("click", (e) => {
    e.preventDefault();
    showTokenView();
  });
  $("btn-back-token").addEventListener("click", showTokenView);
  $("btn-refresh").addEventListener("click", refreshAll);
  $("btn-metamask").addEventListener("click", addToMetaMask);

  $("btn-copy-contract").addEventListener("click", async () => {
    await navigator.clipboard.writeText(CONTRACT_ADDRESS);
    $("btn-copy-contract").textContent = "Copied";
    setTimeout(() => ($("btn-copy-contract").textContent = "Copy"), 1400);
  });

  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    inspectQuery($("search-input").value);
  });

  document.querySelectorAll(".main-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchMainTab(btn.getAttribute("data-tab")));
  });

  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.activeFilter = chip.getAttribute("data-filter");
      renderTransfers();
    });
  });

  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest(".link-btn");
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

  $("btn-auth-lock").addEventListener("click", disconnectSigner);
  $("btn-auth-unlock-key").addEventListener("click", () => {
    const raw = $("auth-key-input").value.trim();
    const key = raw.startsWith("0x") ? raw : "0x" + raw;
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
      alert("Enter a valid 64-character hex private key.");
      return;
    }
    activeSigner = new ethers.Wallet(key, provider);
    showConnectedSigner();
  });

  $("btn-auth-unlock-mm").addEventListener("click", async () => {
    if (!window.ethereum) return alert("No Web3 wallet (MetaMask) detected.");
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: cfg.CHAIN_ID_HEX }] });
    } catch (_) {}
    try {
      const browserProvider = new ethers.BrowserProvider(window.ethereum);
      activeSigner = await browserProvider.getSigner();
      showConnectedSigner();
    } catch (err) {
      alert("MetaMask connection failed: " + (err.message || err));
    }
  });

  $("btn-grant-minter").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span style="color:var(--danger)">Invalid 0x address.</span>`);
    runSignedTx(`grantMinter(${shortAddr(addr)})`, (c) => c.grantMinter(addr));
  });
  $("btn-revoke-minter").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span style="color:var(--danger)">Invalid 0x address.</span>`);
    runSignedTx(`revokeMinter(${shortAddr(addr)})`, (c) => c.revokeMinter(addr));
  });
  $("btn-grant-burner").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span style="color:var(--danger)">Invalid 0x address.</span>`);
    runSignedTx(`grantBurner(${shortAddr(addr)})`, (c) => c.grantBurner(addr));
  });
  $("btn-revoke-burner").addEventListener("click", () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span style="color:var(--danger)">Invalid 0x address.</span>`);
    runSignedTx(`revokeBurner(${shortAddr(addr)})`, (c) => c.revokeBurner(addr));
  });
  $("btn-cb-check").addEventListener("click", async () => {
    const addr = $("cb-addr").value.trim();
    if (!ethers.isAddress(addr)) return authLog(`<span style="color:var(--danger)">Invalid 0x address.</span>`);
    try {
      const [isMinter, isBurner, remaining] = await Promise.all([
        contract.isMinter(addr),
        contract.isBurner(addr),
        contract.remainingDailyMint(addr).catch(() => null)
      ]);
      const remStr = remaining === null ? "" : ` | remainingDailyMint: ${fmtBoil(remaining, 2)} ${state.symbol}`;
      authLog(`${escapeHtml(addr)} &rarr; isMinter: <strong>${isMinter}</strong> | isBurner: <strong>${isBurner}</strong>${remStr}`);
    } catch (err) {
      authLog(`<span style="color:var(--danger)">Query failed (deploy v2 BoilerCoin.sol first): ${escapeHtml(err.message)}</span>`);
    }
  });

  $("btn-set-limit").addEventListener("click", () => {
    const val = $("limit-amount").value.trim();
    if (val === "" || Number(val) < 0) return authLog(`<span style="color:var(--danger)">Enter a valid amount.</span>`);
    runSignedTx(`setDailyMintLimit(${val})`, (c) => c.setDailyMintLimit(ethers.parseUnits(val, state.decimals)));
  });
  $("btn-freeze-limit").addEventListener("click", () => {
    runSignedTx("setDailyMintLimit(0)", (c) => c.setDailyMintLimit(0n));
  });
  $("btn-set-tax").addEventListener("click", () => {
    const pct = Number($("tax-percent").value);
    if (!Number.isInteger(pct) || pct < 0 || pct > 50) return authLog(`<span style="color:var(--danger)">Tax must be 0–50.</span>`);
    runSignedTx(`setTransferTaxBps(${pct * 100})`, (c) => c.setTransferTaxBps(BigInt(pct * 100)));
  });
  function resolveAddrInput(raw) {
    const val = (raw || "").trim();
    if (ethers.isAddress(val)) return val;
    const resolved = state.nameToAddr.get(val.toLowerCase());
    return resolved || null;
  }

  $("btn-do-mint").addEventListener("click", () => {
    const to = resolveAddrInput($("mint-to").value);
    const amt = $("mint-amount").value.trim();
    const reason = $("mint-reason").value.trim() || "central_bank";
    if (!to) return authLog(`<span style="color:var(--danger)">Invalid recipient address or unknown username.</span>`);
    if (!amt || Number(amt) <= 0) return authLog(`<span style="color:var(--danger)">Invalid amount.</span>`);
    runSignedTx(`mint(${shortAddr(to)}, ${amt})`, (c) => c.mint(to, ethers.parseUnits(amt, state.decimals), reason));
  });
  $("btn-do-burn").addEventListener("click", () => {
    const target = resolveAddrInput($("burn-target").value);
    const pct = Number($("burn-percent").value);
    if (!target) return authLog(`<span style="color:var(--danger)">Invalid target address or unknown username.</span>`);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) return authLog(`<span style="color:var(--danger)">Percent must be 1–100.</span>`);
    runSignedTx(`adminBurn(${shortAddr(target)}, ${pct}%)`, (c) => c.adminBurn(target, BigInt(pct * 100)));
  });
  $("btn-do-transfer").addEventListener("click", () => {
    const to = resolveAddrInput($("xfer-to").value);
    const amt = $("xfer-amount").value.trim();
    if (!to) return authLog(`<span style="color:var(--danger)">Invalid recipient address or unknown username.</span>`);
    if (!amt || Number(amt) <= 0) return authLog(`<span style="color:var(--danger)">Invalid amount.</span>`);
    runSignedTx(`transfer(${shortAddr(to)}, ${amt} ${state.symbol})`, (c) => c.transfer(to, ethers.parseUnits(amt, state.decimals)));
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
