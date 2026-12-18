import SwiftUI

struct ShareView: View {
    @ObservedObject var model: ShareModel

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Compartir con JARVIS")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { model.close() }
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView()
        case .signedOut:
            notice("person.crop.circle.badge.exclamationmark", "Abrí JARVIS una vez con tu sesión para poder compartirle cosas.", tint: .orange)
        case .done(let text):
            notice("checkmark.circle.fill", text, tint: .green)
        default:
            form
        }
    }

    private var form: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                shared
                if model.sharesLink {
                    note
                    others
                } else {
                    actions
                    if model.action != .save { note }
                }
                if model.conversations.count > 1 && (model.sharesLink || model.action != .save) { conversation }
                if case .failed(let text) = model.phase {
                    Label(text, systemImage: "exclamationmark.triangle.fill")
                        .font(.subheadline)
                        .foregroundStyle(.red)
                }
            }
            .padding(20)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            Group {
                if model.sharesLink { linkButtons } else { send }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 12)
        }
    }

    private var shared: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(model.summary.capitalizedFirst)
                .font(.headline)
            ForEach(model.files.prefix(4)) { file in
                Label(file.name, systemImage: file.symbol)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            if model.files.count > 4 {
                Text("y \(model.files.count - 4) más")
                    .foregroundStyle(.secondary)
            }
            if let text = model.text {
                Text(text)
                    .lineLimit(3)
                    .foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 12) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 10)], spacing: 10) {
                ForEach(ShareModel.Action.forFiles) { action in
                    Button {
                        withAnimation(.snappy) { model.action = action }
                    } label: {
                        Label(action.title, systemImage: action.symbol)
                            .frame(maxWidth: .infinity)
                    }
                    .modifier(Chip(selected: model.action == action))
                    .accessibilityAddTraits(model.action == action ? .isSelected : [])
                }
            }
            Text(detail(model.action))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private var others: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("«Descargar» baja el video a Archivos y te avisa en el chat. «Mandar a JARVIS» lo deja en el chat con lo que le escribas, sin bajar nada.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            HStack(spacing: 10) {
                ForEach([ShareModel.Action.summarize, ShareModel.Action.save]) { action in
                    Button {
                        model.send(action)
                    } label: {
                        Label(action.title, systemImage: action.symbol)
                            .frame(maxWidth: .infinity)
                    }
                    .modifier(Chip(selected: false))
                    .disabled(isSending)
                }
            }
        }
    }

    private var conversation: some View {
        HStack {
            Text("Conversación")
                .foregroundStyle(.secondary)
            Spacer()
            Picker("Conversación", selection: $model.conversationId) {
                ForEach(model.conversations) { item in
                    Text(item.label).tag(Optional(item.id))
                }
            }
            .pickerStyle(.menu)
        }
        .font(.subheadline)
    }

    private var linkButtons: some View {
        VStack(spacing: 10) {
            if case .sending(let step) = model.phase {
                HStack(spacing: 8) {
                    ProgressView()
                    Text(step)
                }
                .frame(maxWidth: .infinity, minHeight: 50)
            } else {
                Button {
                    model.send(.download)
                } label: {
                    Label("Descargar", systemImage: "arrow.down.circle")
                        .frame(maxWidth: .infinity)
                }
                .modifier(Chip(selected: true))
                .controlSize(.large)
                Button {
                    model.send(.chat)
                } label: {
                    Label("Mandar a JARVIS", systemImage: "paperplane")
                        .frame(maxWidth: .infinity)
                }
                .modifier(Chip(selected: false))
                .controlSize(.large)
            }
        }
    }

    private var note: some View {
        TextField("Algo más para JARVIS (opcional)", text: $model.note, axis: .vertical)
            .lineLimit(1...4)
            .padding(14)
            .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private var send: some View {
        Button {
            model.send(model.action)
        } label: {
            HStack(spacing: 8) {
                if case .sending(let step) = model.phase {
                    ProgressView()
                    Text(step)
                } else {
                    Text("Mandar")
                }
            }
            .frame(maxWidth: .infinity)
        }
        .modifier(Chip(selected: true))
        .controlSize(.large)
        .disabled(isSending)
    }

    private var isSending: Bool {
        if case .sending = model.phase { return true }
        return false
    }

    private func notice(_ symbol: String, _ text: String, tint: Color) -> some View {
        VStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.system(size: 44))
                .foregroundStyle(tint)
            Text(text)
                .font(.headline)
                .multilineTextAlignment(.center)
        }
        .padding(32)
    }

    private func detail(_ action: ShareModel.Action) -> String {
        switch action {
        case .save: "Queda en Archivos, sin pasar por el chat."
        case .summarize: "JARVIS te lo resume en el chat."
        case .analyze: "JARVIS lo revisa y te dice lo importante."
        case .convert: "JARVIS lo convierte y lo deja en Archivos."
        case .chat: "Llega al chat para seguir desde ahí."
        case .download: "JARVIS baja el video del link a Archivos."
        }
    }
}

private struct Chip: ViewModifier {
    let selected: Bool

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            if selected {
                content.buttonStyle(.glassProminent)
            } else {
                content.buttonStyle(.glass)
            }
        } else if selected {
            content.buttonStyle(.borderedProminent)
        } else {
            content.buttonStyle(.bordered)
        }
    }
}

private extension String {
    var capitalizedFirst: String {
        prefix(1).uppercased() + dropFirst()
    }
}
