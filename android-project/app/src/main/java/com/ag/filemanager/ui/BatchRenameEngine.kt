package com.ag.filemanager.ui

import java.io.File

enum class BatchRenameMode {
    NAME_AND_TYPE,
    TYPE_ONLY
}

object BatchRenameEngine {
    /**
     * Generates renamed target paths supporting:
     * - NAME_AND_TYPE: Custom base name/prefix + sequential number (e.g., a1.pdf, a2.pdf) + extension
     * - TYPE_ONLY: Preserves original base name and updates only extension (e.g., photo.jpg -> photo.png)
     */
    fun computeRenamedTargets(
        files: List<File>,
        mode: BatchRenameMode,
        newNameInput: String,
        startNumber: Int,
        newExtension: String?
    ): List<Pair<File, File>> {
        val cleanExt = newExtension?.trim()?.trimStart('.')?.takeIf { it.isNotEmpty() }

        return files.mapIndexed { index, file ->
            val originalName = file.nameWithoutExtension
            val originalExt = file.extension
            val targetExt = if (file.isDirectory) "" else (cleanExt ?: originalExt)

            val baseName = when (mode) {
                BatchRenameMode.NAME_AND_TYPE -> {
                    val base = newNameInput.trim().ifEmpty { "Item" }
                    if (files.size == 1 && startNumber <= 0) {
                        base
                    } else {
                        "${base}${startNumber + index}"
                    }
                }
                BatchRenameMode.TYPE_ONLY -> {
                    originalName
                }
            }

            val finalName = if (targetExt.isNotEmpty()) "$baseName.$targetExt" else baseName
            file to File(file.parentFile, finalName)
        }
    }
}
