import SwiftUI

/// The Issues tab (docs/todos.md, the web's Issues page in web/Issues.tsx): the issue tracker on the phone. One list by
/// status (In progress, In review, Todo, Backlog, then Done folded), Mine · Agents · All, group chips, search; a tap
/// opens the issue, a swipe marks it done or starts an agent on it. Same words and rules as web/issues.ts.
enum IssueRules {
    static let statuses = ["backlog", "todo", "progress", "review", "done", "canceled"]
    static let names = ["backlog": "Backlog", "todo": "Todo", "progress": "In progress", "review": "In review", "done": "Done", "canceled": "Canceled"]
    static let priorities = ["No priority", "Urgent", "High", "Medium", "Low"]
    /// The list's sections: active work first (web/issues.ts LIST_ORDER); Done and Canceled fold below.
    static let open = ["progress", "review", "todo", "backlog"]
    static func name(_ s: String) -> String { names[s] ?? s.capitalized }
    static func closed(_ i: Issue) -> Bool { i.status == "done" || i.status == "canceled" }

    /// Urgent first by priority (none last), then the manual order, newest first (web/issues.ts byPriority).
    static func byPriority(_ a: Issue, _ b: Issue) -> Bool {
        let p = { (x: Issue) in x.priority == 0 ? 5 : x.priority }
        if p(a) != p(b) { return p(a) < p(b) }
        if (a.order ?? 0) != (b.order ?? 0) { return (a.order ?? 0) < (b.order ?? 0) }
        return a.at > b.at
    }

    /// Search: every word in the key, the title, the notes or a label (web/issues.ts matches).
    static func matches(_ i: Issue, _ q: String) -> Bool {
        let words = q.lowercased().split(whereSeparator: \.isWhitespace)
        if words.isEmpty { return true }
        let hay = "\(i.key) \(i.text) \(i.notes ?? "") \(i.labels.joined(separator: " "))".lowercased()
        return words.allSatisfy { hay.contains($0) }
    }

    static func statusIcon(_ s: String) -> String {
        switch s {
        case "backlog": return "circle.dashed"
        case "todo": return "circle"
        case "progress": return "circle.lefthalf.filled"
        case "review": return "circle.righthalf.filled"
        case "done": return "checkmark.circle.fill"
        default: return "xmark.circle"
        }
    }

    static func statusColor(_ s: String) -> Color {
        switch s {
        case "progress": return Color(hex: 0xB45309, dark: 0xF59E0B)
        case "review": return Color(hex: 0x2563EB, dark: 0x60A5FA)
        case "done": return Color(hex: 0x16A34A, dark: 0x4ADE80)
        default: return Palette.inkFaint
        }
    }

    static func priorityIcon(_ p: Int) -> String {
        switch p {
        case 1: return "exclamationmark.square.fill"
        case 2: return "chart.bar.fill"
        case 3: return "chart.bar"
        case 4: return "chart.bar.xaxis"
        default: return "minus"
        }
    }
}

extension Store {
    /// Loads the issue list; a server without the tracker (404, or a phone listener that refuses it) hides the tab.
    func loadIssues() async {
        guard let api else { return }
        do {
            let l = try await api.issues()
            if l != issueList { issueList = l }
        } catch APIError.http(let code, _) where code == 404 || code == 403 {
            if issueList != nil { issueList = nil }
        } catch {
            // Offline or slow: keep what was there.
        }
    }

    var issueGroups: [IssueGroup] { issueList?.groups ?? [] }
    func issueGroup(_ id: String?) -> IssueGroup? { issueGroups.first { $0.id == id } }
    func labelColor(_ name: String) -> Color { Color(personHex: issueList?.labels.first { $0.name == name }?.color ?? "") ?? Palette.inkFaint }
    /// "You", a teammate's name, "Agent" or "Nobody yet".
    func assigneeName(_ a: String?) -> String {
        guard let a else { return "Nobody yet" }
        if a == "agent" { return "Agent" }
        if a == issueList?.me { return "You" }
        return issueList?.people.first { $0.id == a }?.name ?? a
    }

    func editIssue(_ i: Issue, _ fields: [String: Any]) async -> Bool {
        guard let api else { return false }
        // Shown at once; the reload brings the server's version.
        if var l = issueList, let n = l.issues.firstIndex(where: { $0.id == i.id }) {
            if let s = fields["status"] as? String { l.issues[n].status = s; if s == "done" { l.issues[n].doneAt = Date().timeIntervalSince1970 * 1000 } }
            if let t = fields["title"] as? String { l.issues[n].text = t }
            if let p = fields["priority"] as? Int { l.issues[n].priority = p }
            issueList = l
        }
        do {
            try await api.editIssue(i.key, fields)
            await loadIssues()
            return true
        } catch {
            notice = error.localizedDescription
            await loadIssues()
            return false
        }
    }

    func addIssue(_ fields: [String: Any]) async -> Issue? {
        guard let api else { return nil }
        do {
            let i = try await api.addIssue(fields)
            await loadIssues()
            return i
        } catch {
            notice = error.localizedDescription
            return nil
        }
    }

    /// "Start with an agent" (web/Issues.tsx startAgent): a new task does the issue and marks it done. Its id to open.
    func startAgent(on i: Issue) async -> String? {
        guard let api else { return nil }
        if let t = i.agentTask, let task = task(t), task.status != "archived" { return task.id }
        do {
            let t = try await api.todoTask(["id": i.id])
            await refresh()
            return t.id
        } catch {
            notice = error.localizedDescription
            return nil
        }
    }
}

/// The Issues tab's page.
struct IssuesView: View {
    @EnvironmentObject var store: Store
    /// Opens a task (the agent's, or the one the issue came from).
    let openTask: (String) -> Void
    @AppStorage("issueWho") private var who = "mine"
    @AppStorage("issueGroupFilter") private var groupFilter = "all"
    @State private var query = ""
    @State private var editing: Issue?
    @State private var adding = false
    @State private var showDone = false

    private var shown: [Issue] {
        guard let l = store.issueList else { return [] }
        return l.issues.filter { i in
            (groupFilter == "all" || i.group == groupFilter)
                && (who == "all" || (who == "agents" ? i.assignee == "agent" : i.assignee == l.me))
                && IssueRules.matches(i, query)
        }
    }

    var body: some View {
        let all = shown
        List {
            Section {
                Picker("Who", selection: $who) {
                    Text("Mine").tag("mine")
                    Text("Agents").tag("agents")
                    Text("All").tag("all")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                if !store.issueGroups.isEmpty {
                    groupChips.listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
            }
            ForEach(IssueRules.open, id: \.self) { s in
                let rows = all.filter { $0.status == s }.sorted(by: IssueRules.byPriority)
                if !rows.isEmpty {
                    Section {
                        ForEach(rows) { row($0) }
                    } header: { header(s, rows.count) }
                }
            }
            let done = all.filter(IssueRules.closed).sorted { ($0.doneAt ?? $0.updatedAt) > ($1.doneAt ?? $1.updatedAt) }
            if !done.isEmpty {
                Section {
                    if showDone { ForEach(done.prefix(50)) { row($0) } }
                } header: {
                    Button { withAnimation(.snappy) { showDone.toggle() } } label: {
                        HStack(spacing: 6) {
                            header("done", done.count)
                            Image(systemName: showDone ? "chevron.down" : "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Palette.inkFaint)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(showDone ? "Hide done issues" : "Show done issues")
                }
            }
            if all.filter({ !IssueRules.closed($0) }).isEmpty {
                Text(query.isEmpty ? (who == "mine" ? "Nothing for you to do." : who == "agents" ? "No agent works on an issue." : "No open issues.") : "No issue matches.")
                    .font(.subheadline).foregroundStyle(Palette.inkMuted)
                    .frame(maxWidth: .infinity, alignment: .center).padding(.vertical, 24)
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .listRowSpacing(8)
        .searchable(text: $query, prompt: "Search issues")
        .refreshable { await store.refresh() }
        .navigationTitle("Issues")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { adding = true } label: { Label("New issue", systemImage: "plus") }
                    .keyboardShortcut("n")
            }
        }
        #if DEBUG
        // The shots' `-demoIssue <key>`: that issue's page.
        .onChange(of: store.issueList?.issues.count, initial: true) { _, _ in
            if editing == nil, let k = UserDefaults.standard.string(forKey: "demoIssue"), let i = store.issueList?.issues.first(where: { $0.key == k }) {
                UserDefaults.standard.removeObject(forKey: "demoIssue")
                editing = i
            }
        }
        #endif
        .sheet(item: $editing) { i in IssueEditor(issue: i, openTask: openTask).environmentObject(store) }
        .sheet(isPresented: $adding) {
            IssueEditor(issue: nil, defaultGroup: groupFilter == "all" ? nil : groupFilter, mine: who == "mine", openTask: openTask).environmentObject(store)
        }
    }

    private func header(_ status: String, _ n: Int) -> some View {
        HStack(spacing: 6) {
            Image(systemName: IssueRules.statusIcon(status)).foregroundStyle(IssueRules.statusColor(status))
            Text(IssueRules.name(status)).foregroundStyle(Palette.ink)
            Text("\(n)").foregroundStyle(Palette.inkFaint)
        }
        .font(.footnote.weight(.semibold))
        .textCase(nil)
    }

    private var groupChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Button { groupFilter = "all" } label: { Text("All").padding(.horizontal, 12).frame(height: 28) }
                    .buttonStyle(ChipStyle(on: groupFilter == "all"))
                ForEach(store.issueGroups) { g in
                    Button { groupFilter = groupFilter == g.id ? "all" : g.id } label: {
                        HStack(spacing: 4) {
                            Circle().fill(Color(personHex: g.color) ?? Palette.inkFaint).frame(width: 7, height: 7)
                            Text(g.name)
                        }
                        .padding(.horizontal, 10).frame(height: 28)
                    }
                    .buttonStyle(ChipStyle(on: groupFilter == g.id))
                }
            }
            .font(.footnote)
            .padding(.horizontal, 16)
        }
    }

    private func row(_ i: Issue) -> some View {
        Button { editing = i } label: { IssueRow(issue: i) }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear.raisedCard())
            .listRowSeparator(.hidden)
            .swipeActions(edge: .leading) {
                if !IssueRules.closed(i) {
                    Button { done(i) } label: { Label("Done", systemImage: "checkmark") }.tint(.green)
                } else {
                    Button { Task { _ = await store.editIssue(i, ["status": "todo"]) } } label: { Label("Open again", systemImage: "arrow.uturn.backward") }
                }
            }
            .swipeActions(edge: .trailing) {
                if !IssueRules.closed(i) && i.assignee != "agent" {
                    Button { Task { if let id = await store.startAgent(on: i) { openTask(id) } } } label: { Label("Agent", systemImage: "play") }.tint(.indigo)
                }
            }
    }

    private func done(_ i: Issue) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task { _ = await store.editIssue(i, ["status": "done"]) }
    }
}

/// One issue in the list: priority, key, title; below its labels, who does it (an agent's live state) and the due date.
struct IssueRow: View {
    @EnvironmentObject var store: Store
    let issue: Issue

    var body: some View {
        let closed = IssueRules.closed(issue)
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: IssueRules.priorityIcon(issue.priority))
                .font(.system(size: 13))
                .foregroundStyle(issue.priority == 1 ? Palette.danger : Palette.inkMuted)
                .frame(width: 20, height: 22)
                .accessibilityLabel(IssueRules.priorities[min(max(issue.priority, 0), 4)])
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(issue.key).font(.caption.monospaced()).foregroundStyle(Palette.inkFaint)
                    Text(issue.text).font(.body).foregroundStyle(closed ? Palette.inkFaint : Palette.ink).strikethrough(issue.status == "canceled").multilineTextAlignment(.leading)
                }
                let agent = issue.assignee == "agent" ? issue.agentTask.flatMap { store.task($0) } : nil
                HStack(spacing: 8) {
                    if let agent, !closed {
                        Text(agent.view == .input ? "Agent needs you" : agent.status == "archived" ? "Agent finished" : "Agent on it")
                            .fontWeight(.medium)
                            .foregroundStyle(agent.view == .input ? Palette.danger : Palette.inkMuted)
                    } else if issue.assignee != nil || store.issueList?.people.count ?? 0 > 1 {
                        Label(store.assigneeName(issue.assignee), systemImage: issue.assignee == "agent" ? "sparkle" : "person")
                            .labelStyle(.titleAndIcon).foregroundStyle(Palette.inkMuted)
                    }
                    if let due = issue.due, !closed {
                        let d = TodoRules.label(due)
                        Text(d.text).fontWeight(.medium).foregroundStyle(TodoRules.color(d.tone))
                    }
                    ForEach(issue.labels.prefix(3), id: \.self) { l in
                        HStack(spacing: 3) {
                            Circle().fill(store.labelColor(l)).frame(width: 6, height: 6)
                            Text(l)
                        }
                        .foregroundStyle(Palette.inkFaint)
                    }
                    if let g = store.issueGroup(issue.group) {
                        Text(g.name).foregroundStyle(Palette.inkFaint).lineLimit(1)
                    }
                }
                .font(.caption)
                .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}

/// An issue's page (sheet): title, notes, status, priority, who does it, group and labels; the agent's task.
/// `issue` nil: a new issue (left without group and labels, a small model files and labels it, like the web's quick add).
struct IssueEditor: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let issue: Issue?
    var defaultGroup: String?
    /// A new issue from the Mine view: for me (else the backlog).
    var mine = false
    let openTask: (String) -> Void

    @State private var text = ""
    @State private var notes = ""
    @State private var status = "backlog"
    @State private var priority = 0
    @State private var assignee: String?
    @State private var group: String?
    @State private var labels: Set<String> = []
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(issue == nil ? "What needs doing" : "Title", text: $text, axis: .vertical)
                    TextField("Notes", text: $notes, axis: .vertical).foregroundStyle(Palette.inkMuted)
                }
                Section {
                    Picker("Status", selection: $status) {
                        ForEach(IssueRules.statuses, id: \.self) { s in Label(IssueRules.name(s), systemImage: IssueRules.statusIcon(s)).tag(s) }
                    }
                    Picker("Priority", selection: $priority) {
                        ForEach(0..<5) { p in Label(IssueRules.priorities[p], systemImage: IssueRules.priorityIcon(p)).tag(p) }
                    }
                    Picker("Who does it", selection: $assignee) {
                        Text("Nobody yet").tag(String?.none)
                        if let me = store.issueList?.me { Text("You").tag(Optional(me)) }
                        ForEach((store.issueList?.people ?? []).filter { $0.id != store.issueList?.me }, id: \.id) { p in Text(p.name).tag(Optional(p.id)) }
                        if issue?.assignee == "agent" { Text("Agent").tag(Optional("agent")) }
                    }
                    Picker("Group", selection: $group) {
                        Text("None").tag(String?.none)
                        ForEach(store.issueGroups) { g in Text(g.name).tag(Optional(g.id)) }
                    }
                }
                if let all = store.issueList?.labels, !all.isEmpty {
                    Section("Labels") {
                        ForEach(all, id: \.name) { l in
                            Button {
                                if labels.contains(l.name) { labels.remove(l.name) } else { labels.insert(l.name) }
                            } label: {
                                HStack {
                                    Circle().fill(Color(personHex: l.color) ?? Palette.inkFaint).frame(width: 8, height: 8)
                                    Text(l.name).foregroundStyle(Palette.ink)
                                    Spacer()
                                    if labels.contains(l.name) { Image(systemName: "checkmark").foregroundStyle(Palette.ink) }
                                }
                            }
                        }
                    }
                }
                if let i = issue {
                    Section {
                        if let t = i.agentTask.flatMap({ store.task($0) }), t.status != "archived" {
                            Button("Open the agent's task") { dismiss(); openTask(t.id) }
                        } else if !IssueRules.closed(i) {
                            Button {
                                Task {
                                    busy = true
                                    defer { busy = false }
                                    if let id = await store.startAgent(on: i) { dismiss(); openTask(id) }
                                }
                            } label: { Label("Start with an agent", systemImage: "play") }
                            .disabled(busy)
                        }
                        if let from = i.taskId.flatMap({ store.task($0) }), from.id != i.agentTask {
                            Button("Open the task it came from") { dismiss(); openTask(from.id) }
                        }
                    } footer: {
                        if i.agentTask == nil && !IssueRules.closed(i) { Text("An agent works on it in a new task: the issue moves to In progress and is done when the agent is.") }
                    }
                }
            }
            .navigationTitle(issue?.key ?? "New issue")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(issue == nil ? "Add" : "Save") { Task { await save() } }
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                }
            }
        }
        .onAppear(perform: fill)
    }

    private func fill() {
        guard let i = issue else {
            group = defaultGroup
            if mine, let me = store.issueList?.me { assignee = me; status = "todo" }
            return
        }
        text = i.text
        notes = i.notes ?? ""
        status = i.status
        priority = i.priority
        assignee = i.assignee
        group = i.group
        labels = Set(i.labels)
    }

    private func save() async {
        busy = true
        defer { busy = false }
        let fields: [String: Any] = [
            "title": text.trimmingCharacters(in: .whitespacesAndNewlines),
            "notes": notes,
            "status": status,
            "priority": priority,
            "assignee": assignee.map { $0 as Any } ?? NSNull(),
            "group": group.map { $0 as Any } ?? NSNull(),
            "labels": Array(labels).sorted(),
        ]
        if let i = issue {
            if await store.editIssue(i, fields) { dismiss() }
        } else {
            var f = fields
            // Like the web's quick add: without a group or labels a small model names, files and labels it.
            if group == nil && labels.isEmpty { f["tidy"] = true }
            if await store.addIssue(f) != nil { dismiss() }
        }
    }
}
