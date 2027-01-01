package com.ag.filemanager.update

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.ag.filemanager.BuildConfig
import com.ag.filemanager.R
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class UpdateInfo(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
    val hasExplicitVersionCode: Boolean = true
)

class UpdateManager(
    private val activity: Activity,
    private val manifestUrl: String,
    private val onRequestInstallPermission: (Intent) -> Unit,
    private val onRequestStoragePermission: () -> Unit
) {
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingApkUri: Uri? = null
    private var pendingDownloadStart: (() -> Unit)? = null
    private var pollRunnable: Runnable? = null

    fun checkForUpdate() {
        if (!isNetworkAvailable()) {
            showSimpleError("No internet connection. Please check your network and try again.")
            return
        }

        ioExecutor.execute {
            val result = fetchUpdateManifest()
            mainHandler.post {
                result.onSuccess { info ->
                    val verDiff = compareVer(info.versionName, BuildConfig.VERSION_NAME)
                    val isNewer = when {
                        verDiff < 0 -> false
                        verDiff == 0 -> info.hasExplicitVersionCode && info.versionCode > BuildConfig.VERSION_CODE
                        else -> !(info.hasExplicitVersionCode && info.versionCode > 0 && info.versionCode <= BuildConfig.VERSION_CODE)
                    }
                    android.util.Log.i(
                        "UpdateCheck",
                        "Installed=${BuildConfig.VERSION_NAME} (code=${BuildConfig.VERSION_CODE}) vs Remote=${info.versionName} (code=${info.versionCode}, explicit=${info.hasExplicitVersionCode}) -> isNewer=$isNewer"
                    )
                    if (isNewer) {
                        showMinimalUpdateDialog(info)
                    } else {
                        AlertDialog.Builder(activity)
                            .setMessage(activity.getString(R.string.up_to_date))
                            .setPositiveButton("OK", null)
                            .show()
                    }
                }.onFailure { err ->
                    showSimpleError(err.message ?: "Unable to check for updates right now.")
                }
            }
        }
    }

    private fun showMinimalUpdateDialog(info: UpdateInfo) {
        val view = LayoutInflater.from(activity).inflate(R.layout.dialog_update_available, null)
        val currentVersionText = view.findViewById<TextView>(R.id.tvCurrentVersion)
        val newVersionText = view.findViewById<TextView>(R.id.tvNewVersion)
        val progressContainer = view.findViewById<View>(R.id.progressContainer)
        val progressBar = view.findViewById<ProgressBar>(R.id.downloadProgressBar)
        val progressStats = view.findViewById<TextView>(R.id.tvDownloadStats)
        val errorText = view.findViewById<TextView>(R.id.tvDownloadError)

        currentVersionText.text = "Current Version : AG File Manager ${BuildConfig.VERSION_NAME}"
        newVersionText.text = "New Version: AG File Manager ${info.versionName}"
        progressContainer.visibility = View.GONE
        errorText.visibility = View.GONE

        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.update_title)
            .setView(view)
            .setCancelable(false)
            .setNegativeButton("Cancel") { d, _ ->
                stopPolling()
                d.dismiss()
            }
            .setPositiveButton("Download", null)
            .create()

        dialog.setOnShowListener {
            val downloadBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            downloadBtn.setOnClickListener {
                // On Android <= 9 (API <= 28), DownloadManager.setDestinationInExternalPublicDir requires WRITE_EXTERNAL_STORAGE
                if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
                    ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED
                ) {
                    pendingDownloadStart = {
                        downloadBtn.isEnabled = false
                        errorText.visibility = View.GONE
                        progressContainer.visibility = View.VISIBLE
                        startDownloadAndTrack(info, progressBar, progressStats, errorText, dialog)
                    }
                    onRequestStoragePermission()
                    return@setOnClickListener
                }

                downloadBtn.isEnabled = false
                errorText.visibility = View.GONE
                progressContainer.visibility = View.VISIBLE
                startDownloadAndTrack(info, progressBar, progressStats, errorText, dialog)
            }
        }

        dialog.show()
    }

    fun onStoragePermissionResult(granted: Boolean) {
        if (granted) {
            pendingDownloadStart?.invoke()
            pendingDownloadStart = null
        } else {
            showSimpleError("Storage permission is required to save APK to Download folder.")
        }
    }

    private fun startDownloadAndTrack(
        info: UpdateInfo,
        progressBar: ProgressBar,
        progressStats: TextView,
        errorText: TextView,
        dialog: AlertDialog
    ) {
        val fileName = "AG_File_Manager_v${info.versionName}.apk"
        removeExistingApkInPublicDownloads(fileName)

        val resolvedDownloadUrl = resolveReachableApkUrl(info.apkUrl) ?: info.apkUrl
        val downloadManager = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val request = DownloadManager.Request(Uri.parse(resolvedDownloadUrl))
            .setTitle("AG File Manager v${info.versionName}")
            .setDescription("Downloading update package")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setMimeType("application/vnd.android.package-archive")
            .addRequestHeader("User-Agent", "AGFileManager/${BuildConfig.VERSION_NAME}")
            .addRequestHeader("Accept", "application/vnd.android.package-archive, application/octet-stream, */*")
            // Saves directly into /storage/emulated/0/Download/<fileName>
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(true)

        val downloadId = try {
            downloadManager.enqueue(request)
        } catch (e: Exception) {
            errorText.text = "Download failed to start: ${e.localizedMessage}"
            errorText.visibility = View.VISIBLE
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = true
            return
        }

        stopPolling()
        val runner = object : Runnable {
            override fun run() {
                val query = DownloadManager.Query().setFilterById(downloadId)
                val cursor = downloadManager.query(query)
                var keepPolling = true

                cursor?.use { c ->
                    if (c.moveToFirst()) {
                        val status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                        val downloaded = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
                        val total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))

                        if (total > 0L) {
                            val percent = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                            val dlMb = downloaded / (1024.0 * 1024.0)
                            val totalMb = total / (1024.0 * 1024.0)
                            progressBar.isIndeterminate = false
                            progressBar.progress = percent
                            progressStats.text = String.format(
                                Locale.US,
                                "%d%% — %.1f MB / %.1f MB",
                                percent,
                                dlMb,
                                totalMb
                            )
                        } else {
                            progressBar.isIndeterminate = true
                            val dlMb = downloaded / (1024.0 * 1024.0)
                            progressStats.text = String.format(Locale.US, "%.1f MB downloaded", dlMb)
                        }

                        when (status) {
                            DownloadManager.STATUS_SUCCESSFUL -> {
                                keepPolling = false
                                val localUriStr = c.getString(c.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI))
                                dialog.dismiss()
                                resolveAndPromptInstall(downloadManager, downloadId, localUriStr, fileName)
                            }
                            DownloadManager.STATUS_FAILED -> {
                                keepPolling = false
                                val reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
                                errorText.text = mapDownloadFailure(reason)
                                errorText.visibility = View.VISIBLE
                                dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = true
                            }
                        }
                    }
                }

                if (keepPolling) {
                    mainHandler.postDelayed(this, 250L)
                }
            }
        }
        pollRunnable = runner
        mainHandler.post(runner)
    }

    private fun removeExistingApkInPublicDownloads(fileName: String) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val projection = arrayOf(MediaStore.Downloads._ID)
                val selection = "${MediaStore.Downloads.DISPLAY_NAME} = ?"
                activity.contentResolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection,
                    selection,
                    arrayOf(fileName),
                    null
                )?.use { cursor ->
                    while (cursor.moveToNext()) {
                        val id = cursor.getLong(0)
                        val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                        activity.contentResolver.delete(uri, null, null)
                    }
                }
            } else {
                val publicDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                val existing = File(publicDir, fileName)
                if (existing.exists()) existing.delete()
            }
        } catch (_: Exception) {
            // Safe fallback if previous file is owned by another UID
        }
    }

    private fun resolveAndPromptInstall(
        downloadManager: DownloadManager,
        downloadId: Long,
        localUriStr: String?,
        fallbackFileName: String
    ) {
        val publicDownloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val localPath = if (localUriStr?.startsWith("file://") == true) {
            Uri.parse(localUriStr).path
        } else {
            null
        }
        val apkFile = localPath?.let { File(it) }?.takeIf { it.exists() && it.length() > 0L }
            ?: File(publicDownloads, fallbackFileName).takeIf { it.exists() && it.length() > 0L }

        val contentUri: Uri? = when {
            apkFile != null -> FileProvider.getUriForFile(
                activity,
                "${BuildConfig.APPLICATION_ID}.fileprovider",
                apkFile
            )
            else -> downloadManager.getUriForDownloadedFile(downloadId)
        }

        if (contentUri == null) {
            showSimpleError("Downloaded APK could not be located in Download folder.")
            return
        }

        if (apkFile != null) {
            @Suppress("DEPRECATION")
            val sigFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
            } else {
                PackageManager.GET_SIGNATURES
            }
            val archiveInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                activity.packageManager.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.PackageInfoFlags.of(sigFlags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                activity.packageManager.getPackageArchiveInfo(apkFile.absolutePath, sigFlags)
            }

            if (archiveInfo == null || archiveInfo.packageName != BuildConfig.APPLICATION_ID) {
                showSimpleError("Downloaded package is corrupted or mismatched. Please retry.")
                return
            }

            val installedInfo = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    activity.packageManager.getPackageInfo(
                        activity.packageName,
                        PackageManager.PackageInfoFlags.of(sigFlags.toLong())
                    )
                } else {
                    @Suppress("DEPRECATION")
                    activity.packageManager.getPackageInfo(activity.packageName, sigFlags)
                }
            } catch (_: Exception) {
                null
            }

            val installedSigs = extractSha256Signatures(installedInfo)
            val archiveSigs = extractSha256Signatures(archiveInfo)
            if (installedSigs.isNotEmpty() && archiveSigs.isNotEmpty() && installedSigs.intersect(archiveSigs).isEmpty()) {
                AlertDialog.Builder(activity)
                    .setTitle("Reinstall Required Once")
                    .setMessage("The installed version uses an older temporary signing key. Uninstall the old app once, then install ${apkFile.name} from Download — future updates will work cleanly with the Update button.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Uninstall Old App") { _, _ ->
                        try {
                            val uninstallIntent = Intent(
                                Intent.ACTION_DELETE,
                                Uri.parse("package:${activity.packageName}")
                            )
                            activity.startActivity(uninstallIntent)
                        } catch (_: Exception) {
                        }
                    }
                    .show()
                return
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            pendingApkUri = contentUri
            AlertDialog.Builder(activity)
                .setTitle("Install Permission Required")
                .setMessage("Allow AG File Manager to install updates from downloaded APK files.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Allow") { _, _ ->
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    )
                    onRequestInstallPermission(intent)
                }
                .show()
            return
        }

        launchApkInstaller(contentUri)
    }

    private fun extractSha256Signatures(pkgInfo: android.content.pm.PackageInfo?): Set<String> {
        if (pkgInfo == null) return emptySet()
        return try {
            val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val si = pkgInfo.signingInfo
                val modern = if (si != null) {
                    if (si.hasMultipleSigners()) si.apkContentsSigners else si.signingCertificateHistory
                } else null
                if (modern != null && modern.isNotEmpty()) modern else {
                    @Suppress("DEPRECATION")
                    pkgInfo.signatures
                }
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.signatures
            } ?: return emptySet()
            val md = java.security.MessageDigest.getInstance("SHA-256")
            sigs.map { sig ->
                md.digest(sig.toByteArray()).joinToString("") { "%02x".format(it) }
            }.toSet()
        } catch (_: Exception) {
            emptySet()
        }
    }

    fun resumePendingInstallIfGranted() {
        val uri = pendingApkUri ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()) {
            pendingApkUri = null
            launchApkInstaller(uri)
        }
    }

    private fun launchApkInstaller(apkUri: Uri) {
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        try {
            activity.startActivity(installIntent)
        } catch (e: Exception) {
            showSimpleError("Unable to open package installer: ${e.localizedMessage}")
        }
    }

    private fun stopPolling() {
        pollRunnable?.let { mainHandler.removeCallbacks(it) }
        pollRunnable = null
    }

    private fun compareVer(a: String, b: String): Int {
        if (b.isBlank()) return if (a.isNotBlank()) 1 else 0
        val pa = a.removePrefix("v").removePrefix("V").split(".").map { it.toIntOrNull() ?: 0 }
        val pb = b.removePrefix("v").removePrefix("V").split(".").map { it.toIntOrNull() ?: 0 }
        val len = maxOf(pa.size, pb.size, 3)
        for (i in 0 until len) {
            val diff = (pa.getOrNull(i) ?: 0) - (pb.getOrNull(i) ?: 0)
            if (diff != 0) return diff
        }
        return 0
    }

    private fun resolveReachableApkUrl(urlStr: String): String? {
        var currentUrl = urlStr.trim()
        if (currentUrl.isBlank()) return null
        for (hop in 0 until 6) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 4000
                    readTimeout = 4000
                    requestMethod = "HEAD"
                    setRequestProperty("User-Agent", "AGFileManager/${BuildConfig.VERSION_NAME}")
                    setRequestProperty("Accept", "*/*")
                }
                var code = conn.responseCode
                if (code == 405 || code == 403 || code == 501) {
                    conn.disconnect()
                    conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 4000
                        readTimeout = 4000
                        requestMethod = "GET"
                        setRequestProperty("User-Agent", "AGFileManager/${BuildConfig.VERSION_NAME}")
                        setRequestProperty("Range", "bytes=0-0")
                        setRequestProperty("Accept", "*/*")
                    }
                    code = conn.responseCode
                }
                if (code in 300..399) {
                    val location = conn.getHeaderField("Location")?.trim() ?: return null
                    currentUrl = URL(URL(currentUrl), location).toString()
                    continue
                }
                return if (code in 200..299) currentUrl else null
            } catch (_: Exception) {
                return null
            } finally {
                conn?.disconnect()
            }
        }
        return null
    }

    private fun fetchUpdateManifest(): Result<UpdateInfo> {
        val candidates = listOf(
            manifestUrl,
            "https://raw.githubusercontent.com/Abujar287/ag_file_manager/main/version.json"
        ).distinct()

        val lock = Any()
        var lastError: Exception? = null
        var best: UpdateInfo? = null
        val latch = CountDownLatch(candidates.size + 1)

        for (urlStr in candidates) {
            Thread {
                var conn: HttpURLConnection? = null
                try {
                    conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = true
                        connectTimeout = 4500
                        readTimeout = 4500
                        requestMethod = "GET"
                        setRequestProperty("User-Agent", "AGFileManager/${BuildConfig.VERSION_NAME}")
                        setRequestProperty("Cache-Control", "no-cache")
                    }
                    if (conn.responseCode in 200..299) {
                        val body = conn.inputStream.bufferedReader().use { it.readText() }
                        val json = JSONObject(body)
                        val vCode = json.getInt("versionCode")
                        val vName = json.getString("versionName")
                        val rawApkUrl = json.getString("apkUrl")
                        val verifiedUrl = resolveReachableApkUrl(rawApkUrl) ?: rawApkUrl
                        val info = UpdateInfo(
                            versionCode = vCode,
                            versionName = vName,
                            apkUrl = verifiedUrl
                        )
                        synchronized(lock) {
                            val currentBest = best
                            val verCmp = if (currentBest == null) 1 else compareVer(info.versionName, currentBest.versionName)
                            if (currentBest == null || verCmp > 0 || (verCmp == 0 && info.versionCode > currentBest.versionCode)) {
                                best = info
                            }
                        }
                    } else {
                        synchronized(lock) {
                            lastError = IllegalStateException("Update server returned HTTP ${conn.responseCode}")
                        }
                    }
                } catch (e: Exception) {
                    synchronized(lock) {
                        lastError = e
                    }
                } finally {
                    conn?.disconnect()
                    latch.countDown()
                }
            }.start()
        }

        Thread {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL("https://api.github.com/repos/Abujar287/ag_file_manager/releases?per_page=8").openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 4500
                    readTimeout = 4500
                    requestMethod = "GET"
                    setRequestProperty("User-Agent", "AGFileManager/${BuildConfig.VERSION_NAME}")
                    setRequestProperty("Accept", "application/vnd.github+json")
                }
                if (conn.responseCode in 200..299) {
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    val arr = org.json.JSONArray(body)
                    for (i in 0 until arr.length()) {
                        val rel = arr.optJSONObject(i) ?: continue
                        if (rel.optBoolean("draft", false)) continue
                        val relVer = rel.optString("tag_name", "").trim().removePrefix("v").removePrefix("V")
                        if (relVer.isBlank()) continue
                        val assets = rel.optJSONArray("assets") ?: continue
                        var assetUrl = ""
                        for (j in 0 until assets.length()) {
                            val asset = assets.optJSONObject(j) ?: continue
                            val aName = asset.optString("name", "")
                            if (aName.endsWith(".apk", ignoreCase = true)) {
                                assetUrl = asset.optString("browser_download_url", "")
                                if (assetUrl.isNotBlank()) break
                            }
                        }
                        if (assetUrl.isBlank()) continue
                        val verifiedUrl = resolveReachableApkUrl(assetUrl) ?: assetUrl
                        val bodyText = rel.optString("body", "")
                        val buildMatch = Regex("(?:build|version[_\\s-]?code)\\s*[:=#]?\\s*(\\d{1,9})", RegexOption.IGNORE_CASE)
                            .find(bodyText)
                        val parsedCode = buildMatch?.groupValues?.getOrNull(1)?.toIntOrNull()
                        val hasExplicit = parsedCode != null && parsedCode > 0
                        val info = UpdateInfo(
                            versionCode = if (hasExplicit) parsedCode!! else 0,
                            versionName = relVer,
                            apkUrl = verifiedUrl,
                            hasExplicitVersionCode = hasExplicit
                        )
                        synchronized(lock) {
                            val currentBest = best
                            val verCmp = if (currentBest == null) 1 else compareVer(info.versionName, currentBest.versionName)
                            if (currentBest == null || verCmp > 0 || (verCmp == 0 && hasExplicit && !currentBest.hasExplicitVersionCode)) {
                                best = info
                            }
                        }
                        break
                    }
                }
            } catch (e: Exception) {
                synchronized(lock) {
                    if (lastError == null) lastError = e
                }
            } finally {
                conn?.disconnect()
                latch.countDown()
            }
        }.start()

        try {
            latch.await(6000, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }

        return synchronized(lock) {
            best?.let { Result.success(it) }
                ?: Result.failure(lastError ?: IllegalStateException("Unable to fetch update manifest"))
        }
    }

    private fun mapDownloadFailure(reason: Int): String = when (reason) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "Not enough storage space in Download folder."
        DownloadManager.ERROR_CANNOT_RESUME,
        DownloadManager.ERROR_HTTP_DATA_ERROR -> "Network interrupted while downloading APK."
        DownloadManager.ERROR_FILE_ERROR -> "Cannot write APK to /storage/emulated/0/Download/."
        404 -> "Update APK not found (HTTP 404). Make sure the release APK is published and repository is public."
        else -> "Download failed (code $reason). Please try again."
    }

    private fun isNetworkAvailable(): Boolean {
        val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun showSimpleError(message: String) {
        AlertDialog.Builder(activity)
            .setTitle("Update Error")
            .setMessage(message)
            .setPositiveButton("OK", null)
            .show()
    }
}
