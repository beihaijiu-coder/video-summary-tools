import Foundation
import AppKit
import Vision

struct OcrResult: Codable {
  let path: String
  let text: String
  let observations: [String]
}

func recognizeText(path: String) -> OcrResult {
  guard
    let image = NSImage(contentsOfFile: path),
    let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
  else {
    return OcrResult(path: path, text: "", observations: [])
  }

  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]

  let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
  do {
    try handler.perform([request])
  } catch {
    return OcrResult(path: path, text: "", observations: [])
  }

  let observations = (request.results ?? [])
    .compactMap { $0.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }

  return OcrResult(
    path: path,
    text: observations.joined(separator: "\n"),
    observations: observations
  )
}

let paths = Array(CommandLine.arguments.dropFirst())
let results = paths.map { recognizeText(path: $0) }
let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]

if let data = try? encoder.encode(results), let output = String(data: data, encoding: .utf8) {
  print(output)
} else {
  print("[]")
}
