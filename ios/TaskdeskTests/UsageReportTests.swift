import XCTest
@testable import Taskdesk

/// The phone's Usage page (UsageReport.swift): it reads GET /api/usage and says the same as web/Usage.tsx.
final class UsageReportTests: XCTestCase {
    private func summary(_ extra: String = "") -> UsageSummary {
        let json = """
        {"from":0,"to":1,"days":7,"scope":"all","total":{"cost":200,"paid":50,"perUse":10,"subscriptions":40,"calls":1234,"tokens":9},
         "fees":[{"id":"a1","vendor":"claude","label":"Alice","plan":null,"planName":null,"source":null,"monthly":null,"inPeriod":0},
                 {"id":"openai:bob","vendor":"openai","label":"Bob · Codex","plan":"plus","planName":"Plus","source":"api","monthly":20,"inPeriod":4.6}],
         "feesEditable":true,
         "plans":{"claude":{"list":[],"fetched":null,"error":null,"source":"claude.com/pricing"},"openai":{"list":[],"fetched":1,"error":null,"source":"openai.com"},"google":{"list":[],"fetched":null,"error":"no page","source":"one.google.com"}},
         "paid":[],"prices":{"fetched":0,"source":"built-in"},
         "people":[{"id":"alice","label":"Alice","cost":150,"share":0.75,"calls":10}],
         "kinds":[],"categories":[],"models":[],
         "daily":[{"day":"2026-12-01","cost":20,"paid":5,"byPerson":{"alice":20}}],
         "top":[{"id":"t1","title":"Build","person":"alice","category":"coding","cost":80,"calls":40,"kinds":{},"model":"opus","avgContext":120000,"cacheHit":0.9,"why":"Opus"}],
         "stats":{"cacheHit":0.9,"over400k":0.1,"over400kCalls":0.05,"opusShare":0.8,"avgContext":150000,
                  "contexts":[{"label":"<50k","calls":0,"cost":0,"perCall":0},{"label":"50–100k","calls":4,"cost":20,"perCall":5}],
                  "parts":{"input":10,"output":30,"cacheRead":120,"cacheWrite":40},"night":0.2},
         "change":null,"unsorted":0,"classifying":false\(extra)}
        """
        return try! JSONDecoder().decode(UsageSummary.self, from: Data(json.utf8))
    }

    func testMoneyLikeTheWeb() {
        XCTAssertEqual(UsageReport.money(1234.4), "$1,234")
        XCTAssertEqual(UsageReport.money(42.4), "$42")
        XCTAssertEqual(UsageReport.money(4.5), "$4.50")
        XCTAssertEqual(UsageReport.pct(0.256), "26 %")
        XCTAssertEqual(UsageReport.kTok(150_400), "150k")
    }

    func testDecodesTheServerSummary() {
        let s = summary()
        XCTAssertEqual(s.total.paid, 50)
        XCTAssertEqual(s.fees?.count, 2)
        XCTAssertEqual(s.top.first?.title, "Build")
    }

    func testCostPartsAddUpInReaderOrder() {
        let parts = UsageReport.costParts(summary())
        XCTAssertEqual(parts.map(\.id), ["cacheRead", "cacheWrite", "output", "input"])
        XCTAssertEqual(parts.reduce(0) { $0 + $1.cost }, 200)
        XCTAssertEqual(parts[0].share, 0.6, accuracy: 0.0001)
    }

    func testContextRowsSkipEmptySizes() {
        XCTAssertEqual(UsageReport.contextRows(summary()).map(\.id), ["50–100k"])
    }

    func testNotesNameBrokenSourcesAndUnknownPlans() {
        let s = summary()
        XCTAssertEqual(UsageReport.paidNote(s), "actually paid · some plans unknown")
        let notes = UsageReport.subscriptionNotes(s)
        XCTAssertTrue(notes.contains("Pick it in Settings › Usage on the web"))
        XCTAssertFalse(notes.contains("one.google.com"), "a vendor no row uses is not named")
        XCTAssertFalse(notes.contains("a month in total"))
    }

    /// 2026-12-07 12:00 UTC, the day a price list was last read.
    private let dec7 = 1_796_644_800_000.0
    private func withPlan(_ vendor: String, _ plan: UsageSummary.PlanList) -> UsageSummary {
        var s = summary()
        s.plans?[vendor] = plan
        return s
    }

    func testADayAsTheWebWritesIt() {
        let utc = TimeZone(identifier: "UTC")!
        XCTAssertEqual(UsageReport.day(dec7, lang: .en, zone: utc), "12/7/2026")
        XCTAssertEqual(UsageReport.day(dec7, lang: .de, zone: utc), "7.12.2026")
    }

    func testAStaleListStillCountsAndSaysItsDate() {
        let s = withPlan("openai", .init(source: "openai.com", fetched: dec7, error: nil, stale: true))
        let date = UsageReport.day(dec7)
        XCTAssertEqual(UsageReport.staleSince(s), dec7)
        XCTAssertEqual(UsageReport.paidNote(s), "actually paid · plan prices from \(date)")
        let notes = UsageReport.subscriptionNotes(s)
        XCTAssertTrue(notes.contains("Prices from \(date), the pricing page could not be read (openai.com). OpenAI subscriptions count at the last known prices."))
        XCTAssertFalse(notes.contains("don't count"), "its prices still count, it is not broken")
        var onlyBob = s
        onlyBob.fees = s.fees?.filter { $0.vendor == "openai" }
        XCTAssertTrue(UsageReport.subscriptionNotes(onlyBob).contains("$20 a month in total."), "the total still shows")
    }

    func testTheOldestStaleListGivesTheCardItsDate() {
        let dec5 = 1_796_472_000_000.0
        var s = withPlan("openai", .init(source: "openai.com", fetched: dec7, error: nil, stale: true))
        s.plans?["claude"] = .init(source: "claude.com/pricing", fetched: dec5, error: nil, stale: true)
        XCTAssertEqual(UsageReport.staleSince(s), dec5)
    }

    func testAnErrorWinsOverAStaleList() {
        let s = withPlan("openai", .init(source: "openai.com", fetched: dec7, error: "HTTP 500", stale: true))
        XCTAssertEqual(UsageReport.paidNote(s), "actually paid · plan prices unavailable")
        XCTAssertFalse(UsageReport.subscriptionNotes(s).contains("Prices from"))
    }

    func testAStaleListNobodyUsesOrWithoutADateSaysNothing() {
        let unused = withPlan("google", .init(source: "one.google.com", fetched: dec7, error: nil, stale: true))
        let undated = withPlan("openai", .init(source: "openai.com", fetched: nil, error: nil, stale: true))
        for s in [unused, undated] {
            XCTAssertNil(UsageReport.staleSince(s))
            XCTAssertEqual(UsageReport.paidNote(s), "actually paid · some plans unknown")
            XCTAssertFalse(UsageReport.subscriptionNotes(s).contains("Prices from"))
        }
    }

    func testAServerWithoutTheStaleFieldReadsAsFresh() {
        let s = summary()
        XCTAssertNil(s.plans?["openai"]?.stale)
        XCTAssertNil(UsageReport.staleSince(s))
    }
}
