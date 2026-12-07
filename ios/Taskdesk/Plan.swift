import Foundation

/// The agent's step list (Claude Code's TaskCreate/TaskUpdate, TodoWrite in older CLIs), read from the chat's tool
/// events: the same rules as web/plan.ts, checked by the same cases (web/plan.cases.json, PlanTests). The phone listener
/// sends these tools' input as `args` and their result (server/mobile.ts slimEvents). Pure.
struct PlanItem: Equatable {
    enum Status: String { case pending, in_progress, completed }
    var id: String
    var content: String
    var activeForm: String?
    var status: Status
    /// What the step does right now while in progress, else its name.
    var text: String { status == .in_progress && !(activeForm ?? "").isEmpty ? activeForm! : content }
}

/// What the rules read of a chat event.
struct PlanEvent: Decodable {
    var kind: String
    var name: String?
    var args: String?
    var result: String?
    var hidden: Bool = false
    private enum CodingKeys: String, CodingKey { case kind, name, args, result, hidden }
    init(kind: String, name: String?, args: String?, result: String?, hidden: Bool = false) {
        self.kind = kind; self.name = name; self.args = args; self.result = result; self.hidden = hidden
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        args = try c.decodeIfPresent(String.self, forKey: .args)
        result = try c.decodeIfPresent(String.self, forKey: .result)
        hidden = c.contains(.hidden)
    }
}

enum Plan {
    static let tools: Set<String> = ["TodoWrite", "TaskCreate", "TaskUpdate"]

    private static func status(_ v: Any?) -> PlanItem.Status? { (v as? String).flatMap(PlanItem.Status.init(rawValue:)) }

    /// Applies one tool event to a plan (nil: no plan yet).
    static func apply(_ plan: [PlanItem]?, _ ev: PlanEvent) -> [PlanItem]? {
        guard ev.kind == "tool", let name = ev.name, tools.contains(name), !ev.hidden,
              let data = ev.args?.data(using: .utf8),
              let input = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return plan }
        switch name {
        case "TodoWrite":
            guard let todos = input["todos"] as? [[String: Any]] else { return plan }
            return todos.enumerated().map { i, t in
                PlanItem(id: String(i + 1), content: (t["content"]).map { "\($0)" } ?? "", activeForm: t["activeForm"] as? String,
                         status: status(t["status"]) ?? .pending)
            }
        case "TaskCreate":
            // Claude Code numbers a session's steps 1, 2, 3, … ("Task #3 created"); without the result yet, the next one.
            let last = (plan ?? []).map { Int($0.id) ?? 0 }.max() ?? 0
            let fromResult = ev.result.flatMap { r -> String? in
                guard let m = r.range(of: #"#(\d+)"#, options: .regularExpression) else { return nil }
                return String(r[m].dropFirst())
            }
            let id = fromResult ?? String(max(0, last) + 1)
            // A new list: a new session starts again at #1, and a list that is all done makes room for the next one.
            let fresh = (plan ?? []).isEmpty || id == "1" || plan!.allSatisfy { $0.status == .completed }
            let content = ((input["subject"] as? String) ?? (input["description"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let item = PlanItem(id: id, content: content, activeForm: input["activeForm"] as? String, status: .pending)
            return (fresh ? [] : plan!.filter { $0.id != id }) + [item]
        default: // TaskUpdate
            guard let plan else { return nil }
            let id = input["taskId"].map { "\($0)" } ?? ""
            if input["status"] as? String == "deleted" { return plan.filter { $0.id != id } }
            let st = status(input["status"])
            return plan.map { p in
                guard p.id == id else { return p }
                var q = p
                if let st { q.status = st }
                if let s = (input["subject"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { q.content = s }
                if let a = input["activeForm"] as? String { q.activeForm = a }
                return q
            }
        }
    }

    /// The current step list of a chat (nil: none).
    static func of(_ events: [PlanEvent]) -> [PlanItem]? {
        var plan: [PlanItem]? = nil
        for e in events { plan = apply(plan, e) }
        return (plan ?? []).isEmpty ? nil : plan
    }

    static func of(_ events: [ChatEvent]) -> [PlanItem]? {
        of(events.lazy.filter { $0.kind == "tool" && tools.contains($0.name ?? "") }
            .map { PlanEvent(kind: $0.kind, name: $0.name, args: $0.args, result: $0.result) })
    }

    /// Steps show only when they help: two or more.
    static func shows(_ plan: [PlanItem]?) -> Bool { (plan?.count ?? 0) >= 2 }

    /// The step in progress (else the first open one) and the counts, for one line.
    static func head(_ plan: [PlanItem]) -> (done: Int, of: Int, index: Int) {
        let done = plan.filter { $0.status == .completed }.count
        let index = plan.firstIndex { $0.status == .in_progress } ?? plan.firstIndex { $0.status != .completed } ?? -1
        return (done, plan.count, index)
    }
}
