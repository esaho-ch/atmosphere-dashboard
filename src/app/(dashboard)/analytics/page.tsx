import { fetchOrders, fetchInvoices, fetchArticles, fetchArticleGroups, fetchContact, fetchOrderPositions, fetchOrderOpenRatio, BexioOrder, BexioInvoice, BexioPositionArticle } from "@/lib/bexio";
import { ChevronDown } from "lucide-react";
import PaymentDonut from "@/components/charts/PaymentDonut";
import ClientGroupsBar from "@/components/charts/ClientGroupsBar";
import ComparisonBar from "@/components/charts/ComparisonBar";

const CHF = (n: number) =>
  "CHF " + Math.round(n).toLocaleString("fr-CH").replace(/\s/g, "'");

const M2 = (n: number) =>
  n.toLocaleString("fr-CH", { maximumFractionDigits: 1 }).replace(/\s/g, "'") + " m²";

const NEUTRAL_ARTICLE_CODE = "00.00.00";

function isSquareMeterUnit(unit: string | null | undefined): boolean {
  const normalized = (unit ?? "").trim().toLowerCase().replace("²", "2").replace(/\s/g, "");
  return normalized === "m2" || normalized === "qm" || normalized === "sqm";
}

function lineSquareMeters(pos: BexioPositionArticle & { is_optional?: boolean }, code: string | undefined): number {
  if (pos.is_optional) return 0;
  const neutral = (code ?? "").replace(/\s/g, "") === NEUTRAL_ARTICLE_CODE;
  if (!neutral && !isSquareMeterUnit(pos.unit_name)) return 0;
  return parseFloat(pos.amount) || 0;
}

const PRODUCT_FAMILIES: { label: string; pattern: RegExp }[] = [
  { label: "Carrelage", pattern: /carrel|gr[eè]s|c[eé]ram|fa[iï]ence|porcel|mosa[iï]/i },
  { label: "Parquet", pattern: /parquet|contrecoll/i },
  { label: "Vinyle", pattern: /vynil|vinyl|vinyle|\blvt\b|\bpvc\b|lino/i },
  { label: "Stratifié", pattern: /stratif/i },
  { label: "Moquette", pattern: /moquette/i },
];

const GENERIC_GROUP = /^(divers|standard|articles?|produits?|neutre|sans groupe|marchandise|stock)$/i;

function matchFamily(text: string): string | null {
  for (const family of PRODUCT_FAMILIES) {
    if (family.pattern.test(text)) return family.label;
  }
  return null;
}

function productType(
  info: { code: string; name: string; description: string; group: string } | undefined,
  positionText: string,
): string {
  const code = (info?.code ?? "").replace(/\s/g, "");
  if (code === NEUTRAL_ARTICLE_CODE) {
    return matchFamily(`${positionText} ${info?.name ?? ""} ${info?.description ?? ""}`) ?? "Neutre";
  }
  const fromCatalog = matchFamily(`${info?.group ?? ""} ${info?.name ?? ""} ${info?.description ?? ""} ${positionText}`);
  if (fromCatalog) return fromCatalog;
  const group = (info?.group ?? "").trim();
  if (group && !GENERIC_GROUP.test(group)) return group;
  return "Autres";
}

const PCT = (n: number) => (n >= 0 ? "+" : "") + (n * 100).toFixed(1) + "%";

function getInvoicePaymentStatus(inv: BexioInvoice): string {
  const remaining = parseFloat(inv.total_remaining_payments) || 0;
  const received = parseFloat(inv.total_received_payments) || 0;
  if (remaining <= 0) return "Payée";
  if (received > 0) return "Partiellement payée";
  return "En suspens";
}

function getYear(dateStr: string) {
  return dateStr ? parseInt(dateStr.substring(0, 4)) : 0;
}

function getYearMonth(dateStr: string) {
  return dateStr ? dateStr.substring(0, 7) : "";
}

function isInPeriod(dateStr: string, startMonth: string, endMonth: string) {
  const ym = getYearMonth(dateStr);
  return ym >= startMonth && ym <= endMonth;
}

function classifyClientGroup(contactName: string): string {
  const n = contactName.toLowerCase();
  if (n.includes("ad carrelage")) return "AD Carrelage SA";
  if (n.includes("sassi")) return "Carrelages Sassi SA";
  if (n.includes("etsa") || n.includes("mic marly") || n.includes("mic ") || n.includes("marly")) return "ETSA — MIC Marly";
  return "Nelson (autres clients)";
}

// En suspens (5) : aucune facture. Partiel (15) : des factures existent, sans couvrir forcément 100 % de la commande.
// Terminé (6) et Annulé (21) ne sont pas des travaux en cours.
// Le chiffre d'affaires ne retient que les commandes en suspens, partielles ou terminées.
const COUNTED_ORDER_STATUSES = new Set([5, 6, 15]);
// Factures : 7 brouillon, 19 annulée. Les autres statuts (en suspens, payée, partielle, impayée) sont comptés.
const EXCLUDED_INVOICE_STATUSES = new Set([7, 19]);

function orderStatusLabel(statusId: number): string {
  if (statusId === 5) return "En suspens";
  if (statusId === 15) return "Partiel";
  if (statusId === 6) return "Terminé";
  if (statusId === 21) return "Annulé";
  return `Statut ${statusId}`;
}

function shiftYear(ym: string, delta: number) {
  return `${parseInt(ym.substring(0, 4)) + delta}${ym.substring(4)}`;
}

function formatMonth(ym: string) {
  const [y, m] = ym.split("-");
  return `${m}.${y}`;
}

function formatDate(iso: string) {
  if (!iso || iso.length < 10) return "";
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

async function buildAnalytics(from: string, to: string) {
  const [allOrders, allInvoices, articles, articleGroups] = await Promise.all([
    fetchOrders(),
    fetchInvoices(),
    fetchArticles(),
    fetchArticleGroups(),
  ]);
  const groupName = new Map(articleGroups.map((group) => [group.id, group.name]));
  const articleInfo = new Map(articles.map((article) => [article.id, {
    code: article.intern_code ?? "",
    name: article.intern_name ?? "",
    description: `${article.intern_description ?? ""} ${article.deliverer_description ?? ""}`,
    group: article.article_group_id != null ? (groupName.get(article.article_group_id) ?? "") : "",
  }]));

  const prevFrom = shiftYear(from, -1);
  const prevTo = shiftYear(to, -1);

  const orders = allOrders.filter((o) => isInPeriod(o.is_valid_from, from, to) && COUNTED_ORDER_STATUSES.has(o.kb_item_status_id));
  const invoices = allInvoices.filter((i) => isInPeriod(i.is_valid_from, from, to) && !EXCLUDED_INVOICE_STATUSES.has(i.kb_item_status_id));
  const prevYearOrders = allOrders.filter((o) => isInPeriod(o.is_valid_from, prevFrom, prevTo) && COUNTED_ORDER_STATUSES.has(o.kb_item_status_id));
  const prevYearInvoices = allInvoices.filter((i) => isInPeriod(i.is_valid_from, prevFrom, prevTo) && !EXCLUDED_INVOICE_STATUSES.has(i.kb_item_status_id));

  // Resolve contact names and square meters together (unique ids, in parallel)
  const contactIds = Array.from(new Set([...orders, ...prevYearOrders].map((o) => o.contact_id)));
  const contactCache = new Map<number, string>();
  const m2ByOrder = new Map<number, number>();
  const areaByOrder = new Map<number, Record<string, number>>();
  const seenOrderIds = new Set<number>();
  const ordersForArea = [...orders, ...prevYearOrders].filter((order) => {
    if (seenOrderIds.has(order.id)) return false;
    seenOrderIds.add(order.id);
    return true;
  });
  await Promise.all([
    Promise.all(
      contactIds.map(async (id) => {
        try {
          const c = await fetchContact(id);
          contactCache.set(id, [c.name_1, c.name_2].filter(Boolean).join(" "));
        } catch {
          contactCache.set(id, "Inconnu");
        }
      })
    ),
    mapPool(ordersForArea, 8, async (order) => {
      const positions = await fetchOrderPositions(order.id);
      const split: Record<string, number> = {};
      let area = 0;
      for (const pos of positions) {
        const info = articleInfo.get(pos.article_id);
        const m2 = lineSquareMeters(pos, info?.code);
        if (!m2) continue;
        const type = productType(info, pos.text ?? "");
        split[type] = (split[type] ?? 0) + m2;
        area += m2;
      }
      m2ByOrder.set(order.id, area);
      areaByOrder.set(order.id, split);
    }),
  ]);

  const enrichedOrders = orders.map((order) => ({
    ...order,
    contact_name: contactCache.get(order.contact_id) ?? "",
    totalHT: parseFloat(order.total_net) || 0,
  }));

  // Overview
  const totalOrdersHT = enrichedOrders.reduce((s, o) => s + o.totalHT, 0);
  const totalInvoicesHT = invoices.reduce((s, i) => s + (parseFloat(i.total_net) || 0), 0);

  // Invoice payment status based on total_remaining_payments
  const statusGroups: Record<string, { amount: number; count: number }> = {};
  for (const inv of invoices) {
    const statusLabel = getInvoicePaymentStatus(inv);
    const ht = parseFloat(inv.total_net) || 0;
    if (!statusGroups[statusLabel]) statusGroups[statusLabel] = { amount: 0, count: 0 };
    statusGroups[statusLabel].amount += ht;
    statusGroups[statusLabel].count += 1;
  }
  const paidHT = statusGroups["Payée"]?.amount ?? 0;
  const unpaidHT = totalInvoicesHT - paidHT;

  const totalM2 = enrichedOrders.reduce((sum, order) => sum + (m2ByOrder.get(order.id) ?? 0), 0);
  const sumArea = (list: { id: number }[]) => {
    const out: Record<string, number> = {};
    for (const order of list) {
      const split = areaByOrder.get(order.id);
      if (!split) continue;
      for (const [type, m2] of Object.entries(split)) out[type] = (out[type] ?? 0) + m2;
    }
    return out;
  };
  const curTypes = sumArea(orders);
  const prevTypes = sumArea(prevYearOrders);
  const productTypes = Array.from(new Set([...Object.keys(curTypes), ...Object.keys(prevTypes)]))
    .map((name) => ({ name, m2: curTypes[name] ?? 0, prevM2: prevTypes[name] ?? 0 }))
    .filter((type) => Math.abs(type.m2) >= 0.05 || Math.abs(type.prevM2) >= 0.05)
    .sort((a, b) => b.m2 - a.m2 || b.prevM2 - a.prevM2)
    .map((type) => ({ ...type, pct: totalM2 > 0 ? type.m2 / totalM2 : 0 }));

  // By client group
  const clientGroups: Record<string, { total: number; m2: number }> = {};
  for (const o of enrichedOrders) {
    const group = classifyClientGroup(o.contact_name);
    const entry = clientGroups[group] ?? { total: 0, m2: 0 };
    entry.total += o.totalHT;
    entry.m2 += m2ByOrder.get(o.id) ?? 0;
    clientGroups[group] = entry;
  }
  const clientGroupsSorted = Object.entries(clientGroups)
    .sort((a, b) => b[1].total - a[1].total)
    .map(([name, { total, m2 }]) => ({ name, total, m2, pct: totalOrdersHT > 0 ? total / totalOrdersHT : 0 }));

  // Best customers (individual contacts)
  const byContact = new Map<number, { name: string; total: number; count: number; m2: number }>();
  for (const o of enrichedOrders) {
    const entry = byContact.get(o.contact_id) ?? { name: o.contact_name, total: 0, count: 0, m2: 0 };
    entry.total += o.totalHT;
    entry.m2 += m2ByOrder.get(o.id) ?? 0;
    entry.count += 1;
    byContact.set(o.contact_id, entry);
  }
  const topClients = Array.from(byContact.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, 15)
    .map((c) => ({ ...c, pct: totalOrdersHT > 0 ? c.total / totalOrdersHT : 0 }));

  const partialOrders = enrichedOrders.filter((o) => o.kb_item_status_id === 15);
  const openRatioByOrder = new Map<number, number | null>();
  await mapPool(partialOrders, 6, async (order) => {
    openRatioByOrder.set(order.id, await fetchOrderOpenRatio(order.id));
  });

  const wipOrders = enrichedOrders.flatMap((order) => {
    const pending = order.kb_item_status_id === 5;
    const partial = order.kb_item_status_id === 15;
    if (!pending && !partial) return [];
    const openShare = pending ? 1 : (openRatioByOrder.get(order.id) ?? 0);
    const remainingHT = order.totalHT * openShare;
    if (remainingHT < 1) return [];
    return [{
      id: order.id,
      documentNr: order.document_nr,
      title: order.title,
      contactName: order.contact_name,
      clientGroup: classifyClientGroup(order.contact_name),
      date: order.is_valid_from,
      status: orderStatusLabel(order.kb_item_status_id),
      totalHT: order.totalHT,
      invoicedHT: order.totalHT - remainingHT,
      remainingHT,
      remainingM2: (m2ByOrder.get(order.id) ?? 0) * openShare,
    }];
  }).sort((a, b) => a.date.localeCompare(b.date) || b.remainingHT - a.remainingHT);
  const wipHT = wipOrders.reduce((s, o) => s + o.remainingHT, 0);
  const wipPending = wipOrders.filter((o) => o.status === "En suspens");
  const wipPartial = wipOrders.filter((o) => o.status === "Partiel");
  const sumRemaining = (rows: { remainingHT: number }[]) => rows.reduce((s, o) => s + o.remainingHT, 0);

  // Comparison with the same months one year earlier
  const sumNet = (xs: { total_net: string }[]) => xs.reduce((s, x) => s + (parseFloat(x.total_net) || 0), 0);
  const paidNet = (xs: BexioInvoice[]) => sumNet(xs.filter((i) => getInvoicePaymentStatus(i) === "Payée"));

  const prevOrdTotal = sumNet(prevYearOrders);
  const curOrdTotal = totalOrdersHT;
  const prevInvTotal = sumNet(prevYearInvoices);
  const curInvTotal = totalInvoicesHT;
  const prevPaid = paidNet(prevYearInvoices);
  const curPaid = paidHT;

  const groupTotals = (xs: BexioOrder[]) => {
    const out: Record<string, number> = {};
    for (const o of xs) {
      const group = classifyClientGroup(contactCache.get(o.contact_id) ?? "");
      out[group] = (out[group] ?? 0) + (parseFloat(o.total_net) || 0);
    }
    return out;
  };
  const groupAreas = (xs: BexioOrder[]) => {
    const out: Record<string, number> = {};
    for (const o of xs) {
      const group = classifyClientGroup(contactCache.get(o.contact_id) ?? "");
      out[group] = (out[group] ?? 0) + (m2ByOrder.get(o.id) ?? 0);
    }
    return out;
  };
  const prevClientGroups = groupTotals(prevYearOrders);
  const curClientGroups = groupTotals(orders);
  const prevClientM2 = groupAreas(prevYearOrders);
  const curClientM2 = groupAreas(orders);
  const prevM2 = prevYearOrders.reduce((sum, order) => sum + (m2ByOrder.get(order.id) ?? 0), 0);

  const allGroups = Array.from(new Set([
    ...Object.keys(prevClientGroups),
    ...Object.keys(curClientGroups),
  ])).sort();

  return {
    from,
    to,
    totalOrdersHT,
    totalM2,
    productTypes,
    totalInvoicesHT,
    orderCount: orders.length,
    invoiceCount: invoices.length,
    paidHT,
    unpaidHT,
    statusGroups,
    clientGroupsSorted,
    topClients,
    ecartOrdresFactures: totalOrdersHT - totalInvoicesHT,
    wipOrders,
    wipHT,
    wipCount: wipOrders.length,
    wipPendingHT: sumRemaining(wipPending),
    wipPendingCount: wipPending.length,
    wipPartialHT: sumRemaining(wipPartial),
    wipPartialCount: wipPartial.length,
    comparison: {
      prevLabel: `${formatMonth(prevFrom)} – ${formatMonth(prevTo)}`,
      curLabel: `${formatMonth(from)} – ${formatMonth(to)}`,
      prevOrdTotal,
      curOrdTotal,
      prevInvTotal,
      curInvTotal,
      prevPaid,
      curPaid,
      prevUnpaid: prevInvTotal - prevPaid,
      curUnpaid: curInvTotal - curPaid,
      prevM2,
      curM2: totalM2,
      allGroups,
      prevClientGroups,
      curClientGroups,
      prevClientM2,
      curClientM2,
    },
  };
}

async function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

function DeltaBadge({ prev, cur }: { prev: number; cur: number }) {
  const delta = prev > 0 ? (cur - prev) / prev : 0;
  const pct = (delta * 100).toFixed(1);
  const positive = delta >= 0;
  return (
    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${positive ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
      {positive ? "+" : ""}{pct}%
    </span>
  );
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; year?: string }>;
}) {
  const sp = await searchParams;
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const yearParam = parseInt(sp.year ?? "");
  const defaultYear = yearParam || now.getFullYear() - 1;

  let from = sp.from && MONTH_RE.test(sp.from) ? sp.from : `${defaultYear}-01`;
  let to = sp.to && MONTH_RE.test(sp.to) ? sp.to : `${defaultYear}-12`;
  if (from > to) [from, to] = [to, from];

  let data: Awaited<ReturnType<typeof buildAnalytics>> | null = null;
  let error = "";
  try {
    data = await buildAnalytics(from, to);
  } catch (e: any) {
    error = e.message;
  }

  const availableYears = [2024, 2025, 2026];
  const periodLabel = `${formatMonth(from)} – ${formatMonth(to)}`;

  return (
    <div className="flex flex-col h-full">
      {/* Page header */}
      <div className="bg-white border-b border-slate-200 px-8 py-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Analyse</h1>
          <p className="text-sm text-slate-400 mt-0.5">Vue d'ensemble des ventes et paiements</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <form action="/analytics" method="get" className="flex items-end gap-2">
            <label className="text-xs text-slate-400 flex flex-col gap-1">
              Du
              <input type="month" name="from" defaultValue={from} max={currentMonth}
                className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
            </label>
            <label className="text-xs text-slate-400 flex flex-col gap-1">
              Au
              <input type="month" name="to" defaultValue={to} max={currentMonth}
                className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
            </label>
            <button type="submit"
              className="px-3 py-1.5 rounded-lg text-sm font-medium bg-slate-900 text-white hover:bg-slate-700 transition-colors">
              Appliquer
            </button>
          </form>
          <div className="flex items-center gap-1">
            {availableYears.map((y) => {
              const active = from === `${y}-01` && to === `${y}-12`;
              return (
                <a key={y} href={`/analytics?from=${y}-01&to=${y}-12`}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    active ? "bg-slate-900 text-white" : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  }`}>
                  {y}
                </a>
              );
            })}
            <a href={`/analytics?from=2024-05&to=${currentMonth}`}
              className="px-3 py-1.5 rounded-lg text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors">
              Tout
            </a>
          </div>
        </div>
      </div>

      <main className="flex-1 px-8 py-6 space-y-6">

        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700 text-sm">
            Erreur API Bexio : {error}
          </div>
        )}

        {data && (
          <>
            {/* 1. Vue d'ensemble */}
            <section>
              <SectionTitle
                num="1"
                title={`Vue d'ensemble — ${periodLabel}`}
                sub="Chiffre d'affaires : commandes HT, hors annulées. Factures HT, hors brouillons et annulées."
              />
              <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 mb-3">
                <StatCard label="Total ordres" value={CHF(data.totalOrdersHT)} sub={`${data.orderCount} documents, hors annulées`} />
                <StatCard label="Surface" value={M2(data.totalM2)} sub="m² commandés, article 00.00.00 inclus" />
                <StatCard label="Total factures" value={CHF(data.totalInvoicesHT)} sub={`${data.invoiceCount} documents, hors brouillons et annulées`} />
                <StatCard label="Travaux en cours" value={CHF(data.wipHT)} sub={`${data.wipCount} commandes, solde non facturé`} accent="amber" />
                <StatCard label="Montant encaissé" value={CHF(data.paidHT)} sub={`${((data.totalInvoicesHT > 0 ? (data.paidHT / data.totalInvoicesHT) * 100 : 0)).toFixed(1)}% du facturé`} accent="emerald" />
                <StatCard label="Solde non encaissé" value={CHF(data.unpaidHT)} sub="En suspens + partiel" accent={data.unpaidHT > 50000 ? "red" : "slate"} />
              </div>
              <div className="grid grid-cols-5 gap-4">
                <div className="col-span-3 bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                  <table className="w-full text-sm">
                    <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                      <tr>
                        <th className="text-left px-5 py-3 font-semibold">Statut des factures</th>
                        <th className="text-right px-5 py-3 font-semibold">Montant HT</th>
                        <th className="text-right px-5 py-3 font-semibold">Documents</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(data.statusGroups).map(([label, { amount, count }]) => (
                        <tr key={label} className="border-b border-slate-50 last:border-0">
                          <td className="px-5 py-3 text-slate-700">{label}</td>
                          <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(amount)}</td>
                          <td className="px-5 py-3 text-right text-slate-500">{count}</td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50 border-t border-slate-200">
                        <td className="px-5 py-3 text-slate-500 text-xs">Écart ordres › factures (non encore facturé)</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-700 tabular-nums">{CHF(data.ecartOrdresFactures)}</td>
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="col-span-2 bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col">
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide px-5 pt-4 pb-1">Répartition des paiements</p>
                  <div className="flex-1 px-2 pb-3">
                    <PaymentDonut data={Object.entries(data.statusGroups).map(([label, { amount }]) => ({ label, amount }))} />
                  </div>
                </div>
              </div>
            </section>

            {/* 2. Surface par type */}
            <section>
              <SectionTitle
                num="2"
                title={`Surface par type de produit — ${periodLabel}`}
                sub="m² commandés. L'article neutre 00.00.00 est classé d'après le texte de la ligne."
              />
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                    <tr>
                      <th className="text-left px-5 py-3 font-semibold">Type</th>
                      <th className="text-right px-5 py-3 font-semibold">m²</th>
                      <th className="text-right px-5 py-3 font-semibold w-48">Part</th>
                      <th className="text-right px-5 py-3 font-semibold">m² {data.comparison.prevLabel}</th>
                      <th className="text-right px-5 py-3 font-semibold">Évolution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.productTypes.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-5 py-6 text-center text-slate-400">Aucune surface sur cette période</td>
                      </tr>
                    )}
                    {data.productTypes.map((type) => (
                      <tr key={type.name} className="border-b border-slate-50 last:border-0">
                        <td className="px-5 py-3 font-medium text-slate-900">{type.name}</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">{M2(type.m2)}</td>
                        <td className="px-5 py-3">
                          <div className="flex items-center justify-end gap-2">
                            <div className="w-24 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                              <div className="bg-slate-700 h-1.5 rounded-full" style={{ width: `${Math.max(0, type.pct) * 100}%` }} />
                            </div>
                            <span className="text-slate-600 font-semibold tabular-nums w-10 text-right text-xs">{(type.pct * 100).toFixed(1)}%</span>
                          </div>
                        </td>
                        <td className="px-5 py-3 text-right text-slate-500 tabular-nums whitespace-nowrap">{M2(type.prevM2)}</td>
                        <td className="px-5 py-3 text-right">
                          {type.prevM2 > 0 ? <DeltaBadge prev={type.prevM2} cur={type.m2} /> : <span className="text-xs text-slate-300">nouveau</span>}
                        </td>
                      </tr>
                    ))}
                    {data.productTypes.length > 0 && (
                      <tr className="bg-slate-50 border-t border-slate-200">
                        <td className="px-5 py-3 text-slate-500 font-semibold text-xs uppercase tracking-wide">Total</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">{M2(data.totalM2)}</td>
                        <td className="px-5 py-3 text-right text-slate-500 font-semibold text-xs">100%</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">{M2(data.comparison.prevM2)}</td>
                        <td />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 3. Travaux en cours */}
            <section>
              <SectionTitle
                num="3"
                title={`Travaux en cours — ${periodLabel}`}
                sub="En suspens : aucune facture, montant entier. Partiel : des factures existent déjà ; seul le solde encore ouvert est compté. Une commande partielle facturée à 100 % n'apparaît pas."
              />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                <StatCard label="Total en cours" value={CHF(data.wipHT)} sub={`${data.wipCount} commandes`} accent="amber" />
                <StatCard label="Sans facture" value={CHF(data.wipPendingHT)} sub={`${data.wipPendingCount} commandes en suspens`} />
                <StatCard label="Solde partiel" value={CHF(data.wipPartialHT)} sub={`${data.wipPartialCount} commandes déjà facturées en partie`} />
              </div>
              <details className="group bg-white rounded-xl border border-slate-200 shadow-sm">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 text-sm text-slate-700 select-none [&::-webkit-details-marker]:hidden">
                  <span className="font-medium">
                    Liste des commandes
                    <span className="ml-2 font-normal text-slate-400">{data.wipCount}</span>
                  </span>
                  <ChevronDown className="size-4 text-slate-400 transition-transform group-open:rotate-180" />
                </summary>
                <div className="overflow-x-auto border-t border-slate-100">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                    <tr>
                      <th className="text-left px-5 py-3 font-semibold">Date</th>
                      <th className="text-left px-5 py-3 font-semibold">Commande</th>
                      <th className="text-left px-5 py-3 font-semibold">Client</th>
                      <th className="text-left px-5 py-3 font-semibold">Groupe</th>
                      <th className="text-left px-5 py-3 font-semibold">Titre</th>
                      <th className="text-left px-5 py-3 font-semibold">Statut</th>
                      <th className="text-right px-5 py-3 font-semibold">Commande HT</th>
                      <th className="text-right px-5 py-3 font-semibold">Déjà facturé</th>
                      <th className="text-right px-5 py-3 font-semibold">Reste à facturer</th>
                      <th className="text-right px-5 py-3 font-semibold">m² restants</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.wipOrders.length === 0 && (
                      <tr>
                        <td colSpan={10} className="px-5 py-6 text-center text-slate-400">
                          Aucun solde non facturé sur cette période
                        </td>
                      </tr>
                    )}
                    {data.wipOrders.map((o) => (
                      <tr key={o.id} className="border-b border-slate-50 last:border-0">
                        <td className="px-5 py-3 text-slate-500 tabular-nums whitespace-nowrap">{formatDate(o.date)}</td>
                        <td className="px-5 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">{o.documentNr}</td>
                        <td className="px-5 py-3 font-medium text-slate-900">{o.contactName || "Inconnu"}</td>
                        <td className="px-5 py-3 text-slate-600">{o.clientGroup}</td>
                        <td className="px-5 py-3 text-slate-500">{o.title || "—"}</td>
                        <td className="px-5 py-3"><StatusPill status={o.status} /></td>
                        <td className="px-5 py-3 text-right text-slate-500 tabular-nums">{CHF(o.totalHT)}</td>
                        <td className="px-5 py-3 text-right text-slate-500 tabular-nums">{CHF(o.invoicedHT)}</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(o.remainingHT)}</td>
                        <td className="px-5 py-3 text-right text-slate-700 tabular-nums whitespace-nowrap">{M2(o.remainingM2)}</td>
                      </tr>
                    ))}
                    {data.wipOrders.length > 0 && (
                      <tr className="bg-slate-50 border-t border-slate-200">
                        <td className="px-5 py-3 text-slate-500 font-semibold text-xs uppercase tracking-wide" colSpan={8}>
                          Total travaux en cours
                        </td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(data.wipHT)}</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          {M2(data.wipOrders.reduce((sum, order) => sum + order.remainingM2, 0))}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </details>
            </section>

            {/* 3. Groupes clients */}
            <section>
              <SectionTitle num="4" title={`Répartition par groupe client — ${periodLabel}`} sub="CA HT des commandes En suspens, Partielles et Terminées, hors annulées." />
              <div className="grid grid-cols-5 gap-4">
                <div className="col-span-3 bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                  <table className="w-full text-sm">
                    <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                      <tr>
                        <th className="text-left px-5 py-3 font-semibold w-8">#</th>
                        <th className="text-left px-5 py-3 font-semibold">Groupe</th>
                        <th className="text-right px-5 py-3 font-semibold">CA HT</th>
                        <th className="text-right px-5 py-3 font-semibold">m²</th>
                        <th className="text-right px-5 py-3 font-semibold w-48">Part</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.clientGroupsSorted.map((g, i) => (
                        <tr key={g.name} className="border-b border-slate-50 last:border-0">
                          <td className="px-5 py-3 text-slate-300 text-xs font-mono">{i + 1}</td>
                          <td className="px-5 py-3 font-medium text-slate-900">{g.name}</td>
                          <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(g.total)}</td>
                          <td className="px-5 py-3 text-right text-slate-700 tabular-nums whitespace-nowrap">{M2(g.m2)}</td>
                          <td className="px-5 py-3">
                            <div className="flex items-center justify-end gap-2">
                              <div className="w-24 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                                <div className="bg-slate-700 h-1.5 rounded-full" style={{ width: `${g.pct * 100}%` }} />
                              </div>
                              <span className="text-slate-600 font-semibold tabular-nums w-10 text-right text-xs">{(g.pct * 100).toFixed(1)}%</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50 border-t border-slate-200">
                        <td className="px-5 py-3" />
                        <td className="px-5 py-3 text-slate-500 font-semibold text-xs uppercase tracking-wide">Total</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(data.totalOrdersHT)}</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">{M2(data.totalM2)}</td>
                        <td className="px-5 py-3 text-right text-slate-500 font-semibold text-xs">100%</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="col-span-2 bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col">
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide px-5 pt-4 pb-1">CA par groupe (CHF HT)</p>
                  <div className="flex-1 px-2 pb-3">
                    <ClientGroupsBar data={data.clientGroupsSorted} />
                  </div>
                </div>
              </div>
            </section>

            {/* Meilleurs clients */}
            <section>
              <SectionTitle num="5" title={`Meilleurs clients — ${periodLabel}`} sub="Classés par chiffre d'affaires HT, hors commandes annulées." />
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                    <tr>
                      <th className="text-left px-5 py-3 font-semibold w-8">#</th>
                      <th className="text-left px-5 py-3 font-semibold">Client</th>
                      <th className="text-right px-5 py-3 font-semibold">Ordres</th>
                      <th className="text-right px-5 py-3 font-semibold">CA HT</th>
                      <th className="text-right px-5 py-3 font-semibold">m²</th>
                      <th className="text-right px-5 py-3 font-semibold w-48">Part</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topClients.length === 0 && (
                      <tr><td colSpan={6} className="px-5 py-6 text-center text-slate-400">Aucun ordre sur cette période</td></tr>
                    )}
                    {data.topClients.map((c, i) => (
                      <tr key={c.name + i} className="border-b border-slate-50 last:border-0">
                        <td className="px-5 py-3 text-slate-300 text-xs font-mono">{i + 1}</td>
                        <td className="px-5 py-3 font-medium text-slate-900">{c.name || "Inconnu"}</td>
                        <td className="px-5 py-3 text-right text-slate-500">{c.count}</td>
                        <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(c.total)}</td>
                        <td className="px-5 py-3 text-right text-slate-700 tabular-nums whitespace-nowrap">{M2(c.m2)}</td>
                        <td className="px-5 py-3 text-right text-slate-600 font-semibold tabular-nums text-xs">{(c.pct * 100).toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 6. Comparaison */}
            <section>
              <SectionTitle
                num="6"
                title={`Comparaison : ${data.comparison.prevLabel} vs ${data.comparison.curLabel}`}
                sub="Même période, un an plus tôt"
              />
              <div className="grid grid-cols-5 gap-4 mb-4">
                <div className="col-span-3 bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                  <table className="w-full text-sm">
                    <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                      <tr>
                        <th className="text-left px-5 py-3 font-semibold">Indicateur</th>
                        <th className="text-right px-5 py-3 font-semibold">{data.comparison.prevLabel}</th>
                        <th className="text-right px-5 py-3 font-semibold">{data.comparison.curLabel}</th>
                        <th className="text-right px-5 py-3 font-semibold">Évolution</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { label: "Total ordres (HT)", prev: data.comparison.prevOrdTotal, cur: data.comparison.curOrdTotal, m2: false },
                        { label: "Surface commandée", prev: data.comparison.prevM2, cur: data.comparison.curM2, m2: true },
                        { label: "Total factures (HT)", prev: data.comparison.prevInvTotal, cur: data.comparison.curInvTotal, m2: false },
                        { label: "Montant encaissé (HT)", prev: data.comparison.prevPaid, cur: data.comparison.curPaid, m2: false },
                        { label: "Solde non encaissé", prev: data.comparison.prevUnpaid, cur: data.comparison.curUnpaid, m2: false },
                      ].map(({ label, prev, cur, m2 }) => (
                        <tr key={label} className="border-b border-slate-50 last:border-0">
                          <td className="px-5 py-3 text-slate-700">{label}</td>
                          <td className="px-5 py-3 text-right text-slate-500 tabular-nums">{m2 ? M2(prev) : CHF(prev)}</td>
                          <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{m2 ? M2(cur) : CHF(cur)}</td>
                          <td className="px-5 py-3 text-right">
                            {prev > 0 ? <DeltaBadge prev={prev} cur={cur} /> : <span className="text-xs text-slate-300">-</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="col-span-2 bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col">
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide px-5 pt-4 pb-1">
                    {data.comparison.prevLabel} vs {data.comparison.curLabel}
                  </p>
                  <div className="flex-1 px-2 pb-3">
                    <ComparisonBar
                      prevYear={data.comparison.prevLabel}
                      curYear={data.comparison.curLabel}
                      data={[
                        { label: "Total ordres (HT)", prev: data.comparison.prevOrdTotal, cur: data.comparison.curOrdTotal },
                        { label: "Total factures (HT)", prev: data.comparison.prevInvTotal, cur: data.comparison.curInvTotal },
                        { label: "Montant encaissé (HT)", prev: data.comparison.prevPaid, cur: data.comparison.curPaid },
                        { label: "Solde non encaissé", prev: data.comparison.prevUnpaid, cur: data.comparison.curUnpaid },
                      ]}
                    />
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-3 border-b border-slate-100">
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Groupes clients — même période</h3>
                </div>
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 text-xs text-slate-400 uppercase tracking-wide">
                    <tr>
                      <th className="text-left px-5 py-3 font-semibold">Groupe</th>
                      <th className="text-right px-5 py-3 font-semibold">{data.comparison.prevLabel}</th>
                      <th className="text-right px-5 py-3 font-semibold">{data.comparison.curLabel}</th>
                      <th className="text-right px-5 py-3 font-semibold">Évolution</th>
                      <th className="text-right px-5 py-3 font-semibold">m² {data.comparison.prevLabel}</th>
                      <th className="text-right px-5 py-3 font-semibold">m² {data.comparison.curLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.comparison.allGroups.map((group) => {
                      const prev = data!.comparison.prevClientGroups[group] ?? 0;
                      const cur = data!.comparison.curClientGroups[group] ?? 0;
                      const prevArea = data!.comparison.prevClientM2[group] ?? 0;
                      const curArea = data!.comparison.curClientM2[group] ?? 0;
                      return (
                        <tr key={group} className="border-b border-slate-50 last:border-0">
                          <td className="px-5 py-3 font-medium text-slate-900">{group}</td>
                          <td className="px-5 py-3 text-right text-slate-500 tabular-nums">{CHF(prev)}</td>
                          <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums">{CHF(cur)}</td>
                          <td className="px-5 py-3 text-right">
                            {prev > 0 ? <DeltaBadge prev={prev} cur={cur} /> : <span className="text-xs text-slate-300">nouveau</span>}
                          </td>
                          <td className="px-5 py-3 text-right text-slate-500 tabular-nums whitespace-nowrap">{M2(prevArea)}</td>
                          <td className="px-5 py-3 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">{M2(curArea)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function SectionTitle({ num, title, sub }: { num: string; title: string; sub?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-base font-bold text-slate-900">
        <span className="text-slate-300 font-mono text-sm mr-2">{num}.</span>{title}
      </h2>
      {sub && <p className="text-xs text-slate-400 mt-0.5">{sub}</p>}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const styles = status === "Partiel"
    ? "bg-sky-100 text-sky-800"
    : "bg-amber-100 text-amber-800";
  return (
    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${styles}`}>
      {status}
    </span>
  );
}

function StatCard({ label, value, sub, accent = "slate" }: {
  label: string; value: string; sub: string; accent?: "slate" | "emerald" | "red" | "amber";
}) {
  const styles = {
    slate:   "bg-white border-slate-200 text-slate-900",
    emerald: "bg-emerald-50 border-emerald-200 text-emerald-800",
    red:     "bg-red-50 border-red-200 text-red-800",
    amber:   "bg-amber-50 border-amber-200 text-amber-900",
  };
  return (
    <div className={`rounded-xl border p-5 shadow-sm ${styles[accent]}`}>
      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">{label}</p>
      <p className="text-xl font-bold tabular-nums">{value}</p>
      <p className="text-xs text-slate-400 mt-1">{sub}</p>
    </div>
  );
}
