import Foundation
import Capacitor
import Photos
import AVFoundation
import AVKit
import UIKit
import ImageIO
import CommonCrypto
import LocalAuthentication
import Security

/// Galeria nativa do FoldAero no iOS: lista a biblioteca de Fotos, gera miniaturas e
/// arquivos para a WebView (em Caches) e exclui com a confirmação do sistema.
@objc(DreamMediaPlugin)
public class DreamMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DreamMediaPlugin"
    public let jsName = "DreamMedia"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "thumbnails", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "full", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "details", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "names", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "move", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "renameAlbum", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteAlbum", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hiddenList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unhide", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteHidden", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockCreate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockVerify", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockConfigure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lockNow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "delete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "dreamview.media", qos: .userInitiated, attributes: .concurrent)
    private let imageManager = PHCachingImageManager()
    private let maxFullCacheBytes: Int64 = 400 * 1024 * 1024

    private lazy var thumbDir: URL = makeDir("dv-thumbs")
    private lazy var fullDir: URL = makeDir("dv-full")

    private func makeDir(_ name: String) -> URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent(name, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func safe(_ id: String) -> String {
        return id.replacingOccurrences(of: "/", with: "_")
    }

    private func status() -> String {
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
        case .authorized: return "granted"
        case .limited: return "limited"
        case .notDetermined: return "prompt"
        default: return "denied"
        }
    }

    // MARK: Permissões

    @objc func info(_ call: CAPPluginCall) {
        // A biblioteca de Fotos não permite renomear arquivos: o app guarda um apelido
        call.resolve(["platform": "ios", "systemDeleteConfirm": true, "canRename": false, "trashMode": "direct", "manageSupported": false, "canManage": false])
    }

    @objc func checkAccess(_ call: CAPPluginCall) {
        call.resolve(["status": status()])
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        if PHPhotoLibrary.authorizationStatus(for: .readWrite) == .limited {
            // Acesso limitado: abre o seletor do sistema para escolher mais fotos
            DispatchQueue.main.async {
                guard let vc = self.bridge?.viewController else {
                    call.resolve(["status": self.status()])
                    return
                }
                PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: vc) { _ in
                    call.resolve(["status": self.status()])
                }
            }
            return
        }
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in
            call.resolve(["status": self.status()])
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
            call.resolve()
        }
    }

    // MARK: Listagem

    @objc func list(_ call: CAPPluginCall) {
        if appLocked {
            call.reject("App bloqueado", "LOCKED")
            return
        }
        queue.async {
            let albums = self.albumMap()
            let options = PHFetchOptions()
            options.includeAssetSourceTypes = [.typeUserLibrary, .typeCloudShared, .typeiTunesSynced]
            let assets = PHAsset.fetchAssets(with: options)
            var items: [[String: Any]] = []
            items.reserveCapacity(assets.count)
            assets.enumerateObjects { asset, _, _ in
                guard asset.mediaType == .image || asset.mediaType == .video else { return }
                let type: String
                if asset.mediaType == .video {
                    type = "video"
                } else {
                    type = asset.playbackStyle == .imageAnimated ? "gif" : "image"
                }
                let created = asset.creationDate ?? asset.modificationDate ?? Date()
                items.append([
                    "id": asset.localIdentifier,
                    "type": type,
                    "mime": "",
                    "name": "",
                    "date": created.timeIntervalSince1970 * 1000,
                    "mod": Int(asset.modificationDate?.timeIntervalSince1970 ?? 0),
                    "album": albums[asset.localIdentifier] ?? "Câmera",
                    "duration": asset.duration,
                    "w": asset.pixelWidth,
                    "h": asset.pixelHeight
                ])
            }
            call.resolve(["items": items])
        }
    }

    /// Mapeia cada foto para a primeira pasta (álbum) em que aparece.
    private func albumMap() -> [String: String] {
        var map: [String: String] = [:]
        func add(_ collections: PHFetchResult<PHAssetCollection>, _ fixedName: String? = nil) {
            collections.enumerateObjects { collection, _, _ in
                let name = fixedName ?? collection.localizedTitle ?? "Álbum"
                PHAsset.fetchAssets(in: collection, options: nil).enumerateObjects { asset, _, _ in
                    if map[asset.localIdentifier] == nil {
                        map[asset.localIdentifier] = name
                    }
                }
            }
        }
        add(PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: .smartAlbumScreenshots, options: nil), "Screenshots")
        add(PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil))
        add(PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumCloudShared, options: nil))
        return map
    }

    // MARK: Miniaturas

    @objc func thumbnails(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        let side = CGFloat(call.getInt("size") ?? 384)
        queue.async {
            let assets = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
            let options = PHImageRequestOptions()
            options.isSynchronous = true
            options.deliveryMode = .highQualityFormat
            options.resizeMode = .fast
            options.isNetworkAccessAllowed = true
            var out: [String: String] = [:]
            assets.enumerateObjects { asset, _, _ in
                let mod = Int(asset.modificationDate?.timeIntervalSince1970 ?? 0)
                let file = self.thumbDir.appendingPathComponent("\(self.safe(asset.localIdentifier))_\(mod).jpg")
                if !FileManager.default.fileExists(atPath: file.path) {
                    self.imageManager.requestImage(for: asset, targetSize: CGSize(width: side, height: side), contentMode: .aspectFill, options: options) { image, _ in
                        if let data = image?.jpegData(compressionQuality: 0.8) {
                            try? data.write(to: file, options: .atomic)
                        }
                    }
                }
                if FileManager.default.fileExists(atPath: file.path) {
                    out[asset.localIdentifier] = file.absoluteString
                }
            }
            call.resolve(["thumbs": out])
        }
    }

    // MARK: Detalhes

    @objc func details(_ call: CAPPluginCall) {
        guard let id = call.getString("id"),
              let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            call.reject("Mídia não encontrada")
            return
        }
        queue.async {
            // O PhotoKit não publica o tamanho do arquivo; "fileSize" pode faltar em itens só na nuvem
            let size = PHAssetResource.assetResources(for: asset).first?.value(forKey: "fileSize") as? Int64
            call.resolve(["size": size ?? 0])
        }
    }

    @objc func names(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        queue.async {
            var out: [String: String] = [:]
            PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil).enumerateObjects { asset, _, _ in
                if let name = PHAssetResource.assetResources(for: asset).first?.originalFilename {
                    out[asset.localIdentifier] = name
                }
            }
            call.resolve(["names": out])
        }
    }

    // MARK: Álbuns

    private func albumNamed(_ name: String) -> PHAssetCollection? {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "title = %@", name)
        return PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: options).firstObject
    }

    @objc func move(_ call: CAPPluginCall) {
        addToAlbum(call, removeFromSource: true)
    }

    @objc func copy(_ call: CAPPluginCall) {
        addToAlbum(call, removeFromSource: false)
    }

    /// No iPhone o arquivo não muda de lugar: pastas são álbuns e a foto apenas entra e sai deles.
    private func addToAlbum(_ call: CAPPluginCall, removeFromSource: Bool) {
        let items = call.getArray("items", JSObject.self) ?? []
        let ids = items.compactMap { $0["id"] as? String }
        let targets = Array(Set(items.compactMap { $0["album"] as? String }))
        guard !targets.isEmpty else {
            call.resolve(["moved": 0, "failed": [String](), "copies": [[String: String]]()])
            return
        }
        queue.async {
            let albums = targets.map { self.albumNamed($0) }
            PHPhotoLibrary.shared().performChanges({
                for (index, target) in targets.enumerated() {
                    let group = items.filter { ($0["album"] as? String) == target }
                    let assets = PHAsset.fetchAssets(withLocalIdentifiers: group.compactMap { $0["id"] as? String }, options: nil)
                    let request = albums[index].flatMap { PHAssetCollectionChangeRequest(for: $0) }
                        ?? PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: target)
                    request.addAssets(assets)
                    guard removeFromSource else { continue }
                    for from in Set(group.compactMap { $0["from"] as? String }) where from != target {
                        guard let source = self.albumNamed(from), let sourceRequest = PHAssetCollectionChangeRequest(for: source) else { continue }
                        let fromIds = group.filter { ($0["from"] as? String) == from }.compactMap { $0["id"] as? String }
                        sourceRequest.removeAssets(PHAsset.fetchAssets(withLocalIdentifiers: fromIds, options: nil))
                    }
                }
            }, completionHandler: { success, error in
                if success {
                    call.resolve(["moved": ids.count, "failed": [String](), "copies": ids.map { ["from": $0, "to": $0] }])
                } else {
                    call.reject("Não foi possível alterar o álbum: \(error?.localizedDescription ?? "erro desconhecido")")
                }
            })
        }
    }

    @objc func renameAlbum(_ call: CAPPluginCall) {
        guard let from = call.getString("from"), let to = call.getString("to"), let album = albumNamed(from) else {
            call.reject("Álbum não encontrado")
            return
        }
        PHPhotoLibrary.shared().performChanges({
            PHAssetCollectionChangeRequest(for: album)?.title = to
        }, completionHandler: { success, _ in
            call.resolve(["done": success])
        })
    }

    @objc func deleteAlbum(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), let album = albumNamed(name) else {
            call.reject("Álbum não encontrado")
            return
        }
        PHPhotoLibrary.shared().performChanges({
            PHAssetCollectionChangeRequest.deleteAssetCollections([album] as NSArray)
        }, completionHandler: { success, _ in
            call.resolve(["done": success])
        })
    }

    // MARK: Pasta oculta

    /// Documents do app, fora do backup: nenhum outro app lê e desinstalar apaga.
    private lazy var hiddenDir: URL = {
        var dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("hidden", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }()

    private func readHidden(_ id: String) -> [String: Any]? {
        let file = hiddenDir.appendingPathComponent(id + ".json")
        guard let data = try? Data(contentsOf: file) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func removeHidden(_ id: String) {
        let files = (try? FileManager.default.contentsOfDirectory(at: hiddenDir, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasPrefix(id + ".") {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Copia e confere cada arquivo; só depois pede ao sistema para apagar os originais.
    @objc func hide(_ call: CAPPluginCall) {
        let items = call.getArray("items", JSObject.self) ?? []
        queue.async {
            var assets: [PHAsset] = []
            var sources: [String] = []
            var copies: [String] = []
            var failed: [String] = []
            for item in items {
                guard let id = item["id"] as? String,
                      let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject,
                      let resource = self.primaryResource(asset) else {
                    failed.append((item["id"] as? String) ?? "")
                    continue
                }
                let hid = UUID().uuidString.lowercased()
                let ext = (resource.originalFilename as NSString).pathExtension
                let name = hid + "." + (ext.isEmpty ? "bin" : ext.lowercased())
                let file = self.hiddenDir.appendingPathComponent(name)
                let options = PHAssetResourceRequestOptions()
                options.isNetworkAccessAllowed = true
                let group = DispatchGroup()
                group.enter()
                var writeError: Error?
                PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: options) { error in
                    writeError = error
                    group.leave()
                }
                group.wait()
                let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
                guard writeError == nil, size > 0 else {
                    self.removeHidden(hid)
                    failed.append(id)
                    continue
                }
                self.writeHiddenThumb(asset, to: self.hiddenDir.appendingPathComponent(hid + ".thumb.jpg"))
                var meta = item as [String: Any]
                meta["hiddenId"] = hid
                meta["file"] = name
                guard let json = try? JSONSerialization.data(withJSONObject: meta),
                      (try? json.write(to: self.hiddenDir.appendingPathComponent(hid + ".json"), options: .atomic)) != nil else {
                    self.removeHidden(hid)
                    failed.append(id)
                    continue
                }
                assets.append(asset)
                sources.append(id)
                copies.append(hid)
            }
            guard !assets.isEmpty else {
                call.resolve(["hidden": [String](), "failed": failed, "cancelled": false])
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetChangeRequest.deleteAssets(assets as NSArray)
            }, completionHandler: { success, _ in
                if !success { copies.forEach { self.removeHidden($0) } }
                call.resolve(["hidden": success ? sources : [String](), "failed": failed, "cancelled": !success])
            })
        }
    }

    private func primaryResource(_ asset: PHAsset) -> PHAssetResource? {
        let resources = PHAssetResource.assetResources(for: asset)
        let edited = resources.first { $0.type == .fullSizePhoto || $0.type == .fullSizeVideo }
        let plain = resources.first { $0.type == .photo || $0.type == .video }
        return edited ?? plain ?? resources.first
    }

    private func writeHiddenThumb(_ asset: PHAsset, to file: URL) {
        let options = PHImageRequestOptions()
        options.isSynchronous = true
        options.deliveryMode = .highQualityFormat
        options.isNetworkAccessAllowed = true
        imageManager.requestImage(for: asset, targetSize: CGSize(width: 512, height: 512), contentMode: .aspectFill, options: options) { image, _ in
            if let data = image?.jpegData(compressionQuality: 0.85) {
                try? data.write(to: file, options: .atomic)
            }
        }
    }

    @objc func hiddenList(_ call: CAPPluginCall) {
        if hiddenLocked {
            call.reject("Pasta bloqueada", "LOCKED")
            return
        }
        queue.async {
            let files = (try? FileManager.default.contentsOfDirectory(at: self.hiddenDir, includingPropertiesForKeys: nil)) ?? []
            var items: [[String: Any]] = []
            for file in files where file.pathExtension == "json" {
                guard var meta = self.readHidden(file.deletingPathExtension().lastPathComponent), let name = meta["file"] as? String else { continue }
                let media = self.hiddenDir.appendingPathComponent(name)
                guard FileManager.default.fileExists(atPath: media.path) else { continue }
                meta["filePath"] = media.absoluteString
                if let id = meta["hiddenId"] as? String {
                    meta["thumbPath"] = self.hiddenDir.appendingPathComponent(id + ".thumb.jpg").absoluteString
                }
                items.append(meta)
            }
            call.resolve(["items": items])
        }
    }

    /// Devolve à biblioteca de Fotos. Com "export", mantém também a cópia oculta.
    @objc func unhide(_ call: CAPPluginCall) {
        if hiddenLocked {
            call.reject("Pasta bloqueada", "LOCKED")
            return
        }
        let ids = call.getArray("ids", String.self) ?? []
        let export = call.getBool("export") ?? false
        var done: [String] = []
        var failed: [String] = []
        queue.async {
            for id in ids {
                guard let meta = self.readHidden(id), let name = meta["file"] as? String else {
                    failed.append(id)
                    continue
                }
                let file = self.hiddenDir.appendingPathComponent(name)
                let isVideo = (meta["type"] as? String) == "video"
                let group = DispatchGroup()
                group.enter()
                var ok = false
                PHPhotoLibrary.shared().performChanges({
                    let request = PHAssetCreationRequest.forAsset()
                    let options = PHAssetResourceCreationOptions()
                    options.originalFilename = (meta["name"] as? String) ?? name
                    request.addResource(with: isVideo ? .video : .photo, fileURL: file, options: options)
                    if let date = meta["date"] as? Double, date > 0 {
                        request.creationDate = Date(timeIntervalSince1970: date / 1000)
                    }
                }, completionHandler: { success, _ in
                    ok = success
                    group.leave()
                })
                group.wait()
                if ok {
                    if !export { self.removeHidden(id) }
                    done.append(id)
                } else {
                    failed.append(id)
                }
            }
            call.resolve(["done": done, "failed": failed])
        }
    }

    @objc func deleteHidden(_ call: CAPPluginCall) {
        if hiddenLocked {
            call.reject("Pasta bloqueada", "LOCKED")
            return
        }
        (call.getArray("ids", String.self) ?? []).forEach { removeHidden($0) }
        call.resolve()
    }

    // MARK: Bloqueio

    private static let lockService = "foldaero.lock"
    private static let lockIterations: UInt32 = 200_000
    private static let lockGrace: TimeInterval = 5
    private var appUnlocked = false
    private var foldersUnlocked = false
    private var backgroundAt: Date?

    public override func load() {
        // O Keychain sobrevive à desinstalação; reinstalar precisa zerar o bloqueio
        let marker = "foldaero.lock.installed"
        if !UserDefaults.standard.bool(forKey: marker) {
            UserDefaults.standard.set(true, forKey: marker)
            deleteLockData()
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.backgroundAt = Date()
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            if let at = self.backgroundAt, Date().timeIntervalSince(at) > Self.lockGrace {
                self.appUnlocked = false
                self.foldersUnlocked = false
            }
            self.backgroundAt = nil
        }
    }

    private var lockQuery: [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.lockService]
    }

    private func readLockData() -> [String: Any]? {
        var query = lockQuery
        query[kSecReturnData as String] = true
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func writeLockData(_ value: [String: Any]) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return false }
        SecItemDelete(lockQuery as CFDictionary)
        var item = lockQuery
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    private func deleteLockData() {
        SecItemDelete(lockQuery as CFDictionary)
    }

    private var appLocked: Bool {
        return ((readLockData()?["appLock"] as? Bool) ?? false) && !appUnlocked
    }

    private var hiddenLocked: Bool {
        return appLocked || (((readLockData()?["hiddenLock"] as? Bool) ?? false) && !foldersUnlocked)
    }

    private var lockAuthenticated: Bool {
        return readLockData() == nil || (!appLocked && foldersUnlocked)
    }

    private func openLock(_ scope: String) {
        if scope == "app" || scope == "all" { appUnlocked = true }
        if scope == "folders" || scope == "all" { foldersUnlocked = true }
    }

    private func lockState() -> [String: Any] {
        let data = readLockData()
        let until = (data?["lockedUntil"] as? Double) ?? 0
        return [
            "configured": data != nil,
            "kind": (data?["kind"] as? String) ?? "",
            "appLock": (data?["appLock"] as? Bool) ?? false,
            "hiddenLock": (data?["hiddenLock"] as? Bool) ?? false,
            "biometricEnabled": (data?["biometric"] as? Bool) ?? false,
            "biometricAvailable": LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
            "folders": (data?["folders"] as? [String]) ?? [String](),
            "appLocked": appLocked,
            "foldersLocked": !foldersUnlocked,
            "retryAfter": max(0, until - Date().timeIntervalSince1970 * 1000)
        ]
    }

    private func deriveSecret(_ secret: String, salt: Data) -> Data? {
        var out = Data(count: 32)
        let password = Array(secret.utf8).map { Int8(bitPattern: $0) }
        let status = out.withUnsafeMutableBytes { outBytes in
            salt.withUnsafeBytes { saltBytes in
                CCKeyDerivationPBKDF(
                    CCPBKDFAlgorithm(kCCPBKDF2), password, password.count,
                    saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count,
                    CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), Self.lockIterations,
                    outBytes.bindMemory(to: UInt8.self).baseAddress, 32
                )
            }
        }
        return Int(status) == kCCSuccess ? out : nil
    }

    @objc func lockStatus(_ call: CAPPluginCall) {
        call.resolve(lockState())
    }

    @objc func lockCreate(_ call: CAPPluginCall) {
        guard lockAuthenticated else {
            call.reject("Confirme o PIN ou a senha atual", "LOCKED")
            return
        }
        guard let secret = call.getString("secret"), !secret.isEmpty else {
            call.reject("Segredo vazio")
            return
        }
        let kind = call.getString("kind") ?? "pin"
        queue.async {
            var salt = Data(count: 16)
            let random = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
            guard random == errSecSuccess, let hash = self.deriveSecret(secret, salt: salt) else {
                call.reject("Não foi possível criar o bloqueio")
                return
            }
            var value = self.readLockData() ?? [:]
            value["kind"] = kind
            value["salt"] = salt.base64EncodedString()
            value["hash"] = hash.base64EncodedString()
            value["fails"] = 0
            value["lockedUntil"] = 0
            guard self.writeLockData(value) else {
                call.reject("Não foi possível criar o bloqueio")
                return
            }
            self.openLock("all")
            call.resolve(self.lockState())
        }
    }

    @objc func lockVerify(_ call: CAPPluginCall) {
        let secret = call.getString("secret") ?? ""
        let scope = call.getString("scope") ?? "all"
        queue.async {
            guard var value = self.readLockData() else {
                call.resolve(["ok": true, "retryAfter": 0])
                return
            }
            let now = Date().timeIntervalSince1970 * 1000
            let until = (value["lockedUntil"] as? Double) ?? 0
            if until > now {
                call.resolve(["ok": false, "retryAfter": until - now])
                return
            }
            let salt = Data(base64Encoded: (value["salt"] as? String) ?? "") ?? Data()
            let expected = Data(base64Encoded: (value["hash"] as? String) ?? "") ?? Data()
            if !expected.isEmpty, self.deriveSecret(secret, salt: salt) == expected {
                value["fails"] = 0
                value["lockedUntil"] = 0
                _ = self.writeLockData(value)
                self.openLock(scope)
                call.resolve(["ok": true, "retryAfter": 0])
                return
            }
            let fails = ((value["fails"] as? Int) ?? 0) + 1
            value["fails"] = fails
            var pause: Double = 0
            if fails >= 5 {
                pause = min(3_600_000, 30_000 * pow(2, Double(min(fails - 5, 10))))
                value["lockedUntil"] = now + pause
            }
            _ = self.writeLockData(value)
            call.resolve(["ok": false, "retryAfter": pause])
        }
    }

    @objc func lockBiometric(_ call: CAPPluginCall) {
        let scope = call.getString("scope") ?? "all"
        LAContext().evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "Desbloquear o FoldAero") { success, _ in
            if success { self.openLock(scope) }
            call.resolve(["ok": success])
        }
    }

    @objc func lockConfigure(_ call: CAPPluginCall) {
        guard lockAuthenticated, var value = readLockData() else {
            call.reject("Confirme o PIN ou a senha", "LOCKED")
            return
        }
        for option in ["appLock", "hiddenLock", "biometric"] {
            if let flag = call.getBool(option) { value[option] = flag }
        }
        if let folders = call.getArray("folders", String.self) { value["folders"] = folders }
        guard writeLockData(value) else {
            call.reject("Não foi possível salvar o bloqueio")
            return
        }
        call.resolve(lockState())
    }

    @objc func lockRemove(_ call: CAPPluginCall) {
        guard lockAuthenticated else {
            call.reject("Confirme o PIN ou a senha", "LOCKED")
            return
        }
        deleteLockData()
        call.resolve(lockState())
    }

    @objc func lockNow(_ call: CAPPluginCall) {
        let scope = call.getString("scope") ?? "all"
        if scope == "app" || scope == "all" { appUnlocked = false }
        if scope == "folders" || scope == "all" { foldersUnlocked = false }
        call.resolve(lockState())
    }

    // MARK: Compartilhar

    /// Exporta os arquivos originais e abre o menu do sistema (AirDrop, Mail, Mensagens...).
    @objc func share(_ call: CAPPluginCall) {
        let ids = (call.getArray("items", JSObject.self) ?? []).compactMap { $0["id"] as? String }
        queue.async {
            let root = self.makeDir("dv-share")
            for old in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
                try? FileManager.default.removeItem(at: old)
            }
            var urls: [URL] = []
            let lock = NSLock()
            let group = DispatchGroup()
            PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil).enumerateObjects { asset, _, _ in
                guard let resource = self.primaryResource(asset) else { return }
                // Cada arquivo em sua pasta: nomes originais podem se repetir
                let dir = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let file = dir.appendingPathComponent(resource.originalFilename)
                let options = PHAssetResourceRequestOptions()
                options.isNetworkAccessAllowed = true
                group.enter()
                PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: options) { error in
                    if error == nil {
                        lock.lock()
                        urls.append(file)
                        lock.unlock()
                    }
                    group.leave()
                }
            }
            group.notify(queue: .main) {
                guard !urls.isEmpty, let vc = self.bridge?.viewController else {
                    call.reject("Não foi possível compartilhar")
                    return
                }
                let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
                if let popover = sheet.popoverPresentationController {
                    popover.sourceView = vc.view
                    popover.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
                }
                vc.present(sheet, animated: true) {
                    call.resolve()
                }
            }
        }
    }

    // MARK: Arquivo completo

    @objc func full(_ call: CAPPluginCall) {
        guard let id = call.getString("id"),
              let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            call.reject("Mídia não encontrada")
            return
        }
        queue.async {
            let name = PHAssetResource.assetResources(for: asset).first?.originalFilename ?? ""
            let isPng = PHAssetResource.assetResources(for: asset).first?.uniformTypeIdentifier == "public.png"
            let base = "\(self.safe(id))_\(Int(asset.modificationDate?.timeIntervalSince1970 ?? 0))"
            let done: (URL?) -> Void = { url in
                if let url = url {
                    let mimes = ["jpg": "image/jpeg", "png": "image/png", "gif": "image/gif"]
                    call.resolve(["path": url.absoluteString, "name": name, "mime": mimes[url.pathExtension] ?? ""])
                } else {
                    call.reject("Não foi possível abrir a mídia")
                }
            }
            if asset.mediaType == .video {
                self.exportVideo(asset, base: base, done: done)
            } else if asset.playbackStyle == .imageAnimated {
                self.exportImageData(asset, file: self.fullDir.appendingPathComponent(base + ".gif"), done: done)
            } else if call.getBool("original") ?? false {
                self.exportOriginalImage(asset, base: base + "_original", done: done)
            } else {
                self.exportImage(asset, file: self.fullDir.appendingPathComponent(base + (isPng ? ".png" : ".jpg")), done: done)
            }
        }
    }

    private func exportImage(_ asset: PHAsset, file: URL, done: @escaping (URL?) -> Void) {
        if FileManager.default.fileExists(atPath: file.path) { return done(file) }
        let options = PHImageRequestOptions()
        options.isSynchronous = true
        options.deliveryMode = .highQualityFormat
        options.isNetworkAccessAllowed = true
        PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: 2560, height: 2560), contentMode: .aspectFit, options: options) { image, _ in
            // PNG continua PNG para não perder a transparência
            let data = file.pathExtension == "png" ? image?.pngData() : image?.jpegData(compressionQuality: 0.9)
            if let data = data, (try? data.write(to: file, options: .atomic)) != nil {
                self.pruneFullCache()
                done(file)
            } else {
                done(nil)
            }
        }
    }

    /// JPEG e PNG vão como estão; HEIC, RAW e outros viram JPEG no maior tamanho aceito pelo editor.
    private func exportOriginalImage(_ asset: PHAsset, base: String, done: @escaping (URL?) -> Void) {
        let jpg = fullDir.appendingPathComponent(base + ".jpg")
        let png = fullDir.appendingPathComponent(base + ".png")
        if FileManager.default.fileExists(atPath: jpg.path) { return done(jpg) }
        if FileManager.default.fileExists(atPath: png.path) { return done(png) }
        let options = PHImageRequestOptions()
        options.isSynchronous = true
        options.deliveryMode = .highQualityFormat
        options.isNetworkAccessAllowed = true
        PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, uti, _, _ in
            guard let data = data else { return done(nil) }
            var file = jpg
            var output: Data? = data
            if uti == "public.png" {
                file = png
            } else if uti != "public.jpeg" {
                output = nil
                let decode: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 8192
                ]
                if let source = CGImageSourceCreateWithData(data as CFData, nil),
                   let image = CGImageSourceCreateThumbnailAtIndex(source, 0, decode as CFDictionary) {
                    output = UIImage(cgImage: image).jpegData(compressionQuality: 0.95)
                }
            }
            if let output = output, (try? output.write(to: file, options: .atomic)) != nil {
                self.pruneFullCache()
                done(file)
            } else {
                done(nil)
            }
        }
    }

    private func exportImageData(_ asset: PHAsset, file: URL, done: @escaping (URL?) -> Void) {
        if FileManager.default.fileExists(atPath: file.path) { return done(file) }
        let options = PHImageRequestOptions()
        options.isSynchronous = true
        options.isNetworkAccessAllowed = true
        PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
            if let data = data, (try? data.write(to: file, options: .atomic)) != nil {
                self.pruneFullCache()
                done(file)
            } else {
                done(nil)
            }
        }
    }

    private func exportVideo(_ asset: PHAsset, base: String, done: @escaping (URL?) -> Void) {
        let file = fullDir.appendingPathComponent(base + ".mp4")
        if FileManager.default.fileExists(atPath: file.path) { return done(file) }
        let options = PHVideoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { avAsset, _, _ in
            guard let avAsset = avAsset else { return done(nil) }
            if let urlAsset = avAsset as? AVURLAsset {
                let target = self.fullDir.appendingPathComponent(base + "." + urlAsset.url.pathExtension.lowercased())
                if !FileManager.default.fileExists(atPath: target.path) {
                    try? FileManager.default.copyItem(at: urlAsset.url, to: target)
                }
                self.pruneFullCache()
                return done(FileManager.default.fileExists(atPath: target.path) ? target : nil)
            }
            // Vídeos em câmera lenta chegam como AVComposition: exporta para MP4
            guard let session = AVAssetExportSession(asset: avAsset, presetName: AVAssetExportPresetHighestQuality) else { return done(nil) }
            session.outputURL = file
            session.outputFileType = .mp4
            session.exportAsynchronously {
                self.pruneFullCache()
                done(session.status == .completed ? file : nil)
            }
        }
    }

    /// Mantém o cache de arquivos completos abaixo do limite, apagando os mais antigos.
    private func pruneFullCache() {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: fullDir, includingPropertiesForKeys: keys) else { return }
        var entries = files.compactMap { url -> (URL, Int64, Date)? in
            guard let v = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, Int64(v.fileSize ?? 0), v.contentModificationDate ?? .distantPast)
        }
        var total = entries.reduce(Int64(0)) { $0 + $1.1 }
        guard total > maxFullCacheBytes else { return }
        entries.sort { $0.2 < $1.2 }
        for entry in entries where total > maxFullCacheBytes {
            try? FileManager.default.removeItem(at: entry.0)
            total -= entry.1
        }
    }

    // MARK: Player nativo

    @objc func playVideo(_ call: CAPPluginCall) {
        if let hidden = call.getString("hidden"), let name = readHidden(hidden)?["file"] as? String {
            DispatchQueue.main.async {
                let controller = AVPlayerViewController()
                controller.player = AVPlayer(url: self.hiddenDir.appendingPathComponent(name))
                controller.modalPresentationStyle = .fullScreen
                self.bridge?.viewController?.present(controller, animated: true) {
                    controller.player?.play()
                }
                call.resolve()
            }
            return
        }
        guard let id = call.getString("id"),
              let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            call.reject("Vídeo não encontrado")
            return
        }
        let options = PHVideoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .automatic
        PHImageManager.default().requestPlayerItem(forVideo: asset, options: options) { item, _ in
            guard let item = item else {
                call.reject("Não foi possível abrir o vídeo")
                return
            }
            DispatchQueue.main.async {
                let controller = AVPlayerViewController()
                controller.player = AVPlayer(playerItem: item)
                controller.modalPresentationStyle = .fullScreen
                self.bridge?.viewController?.present(controller, animated: true) {
                    controller.player?.play()
                }
                call.resolve()
            }
        }
    }

    // MARK: Salvar cópia editada

    @objc func save(_ call: CAPPluginCall) {
        guard let base64 = call.getString("data"), let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
            call.reject("Imagem vazia")
            return
        }
        let name = call.getString("name") ?? "FoldAero.jpg"
        let near = call.getString("near")
        queue.async {
            let merged = self.withCameraData(data, from: near)
            var placeholder: PHObjectPlaceholder?
            PHPhotoLibrary.shared().performChanges({
                let request = PHAssetCreationRequest.forAsset()
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = name
                request.addResource(with: .photo, data: merged, options: options)
                placeholder = request.placeholderForCreatedAsset
            }, completionHandler: { success, error in
                if success {
                    call.resolve(["id": placeholder?.localIdentifier ?? "", "name": name])
                } else {
                    call.reject("Não foi possível salvar: \(error?.localizedDescription ?? "erro desconhecido")")
                }
            })
        }
    }

    /// O canvas descarta o EXIF e já aplica a rotação: copia os dados da câmera, sem a localização.
    private func withCameraData(_ data: Data, from id: String?) -> Data {
        guard let id = id,
              let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject,
              let edited = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(edited),
              type as String == "public.jpeg" else { return data }
        let options = PHImageRequestOptions()
        options.isSynchronous = true
        options.isNetworkAccessAllowed = true
        var original: Data?
        PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { source, _, _, _ in
            original = source
        }
        guard let original = original,
              let source = CGImageSourceCreateWithData(original as CFData, nil),
              let copied = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else { return data }
        var properties = copied
        for key in [kCGImagePropertyGPSDictionary, kCGImagePropertyOrientation, kCGImagePropertyPixelWidth, kCGImagePropertyPixelHeight] {
            properties.removeValue(forKey: key)
        }
        if var tiff = properties[kCGImagePropertyTIFFDictionary] as? [CFString: Any] {
            tiff.removeValue(forKey: kCGImagePropertyTIFFOrientation)
            properties[kCGImagePropertyTIFFDictionary] = tiff
        }
        properties[kCGImageDestinationLossyCompressionQuality] = 0.95
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, type, 1, nil) else { return data }
        CGImageDestinationAddImageFromSource(destination, edited, 0, properties as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : data
    }

    // MARK: Exclusão

    @objc func delete(_ call: CAPPluginCall) {
        let ids = (call.getArray("items", JSObject.self) ?? []).compactMap { $0["id"] as? String }
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
        guard assets.count > 0 else {
            call.resolve(["deleted": true])
            return
        }
        PHPhotoLibrary.shared().performChanges({
            PHAssetChangeRequest.deleteAssets(assets)
        }, completionHandler: { success, _ in
            call.resolve(["deleted": success])
        })
    }
}
