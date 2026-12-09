// Adapter only: all tracing and merging is the pinned, unmodified Contrek core.
#include "PolygonFinder.h"
#include "RawBitmap.h"
#include "RGBMatcher.h"
#include "VerticalMerger.h"
#include "GeoJsonStreamingMerger.h"
#include <chrono>
#include <iomanip>
#include <memory>

using Clock = std::chrono::steady_clock;
double milliseconds(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}
void ring_json(const std::vector<Point>& ring) {
  std::cout << '[';
  bool first = true;
  for (const auto& point : ring) {
    if (!first) std::cout << ',';
    first = false;
    std::cout << '[' << point.x << ',' << point.y << ']';
  }
  // Raw native rings are implicit-closed; preserve every vertex, adding only closure.
  if (!ring.empty()) std::cout << ",[" << ring.front().x << ',' << ring.front().y << ']';
  std::cout << ']';
}
void result_json(const ProcessResult& result) {
  std::cout << "{\"width\":" << result.width << ",\"height\":" << result.height
            << ",\"groups\":" << result.groups << ",\"polygons\":[";
  bool first = true;
  for (const auto& polygon : result.polygons) {
    if (!first) std::cout << ',';
    first = false;
    std::cout << '[';
    ring_json(polygon.outer);
    for (const auto& ring : polygon.inner) { std::cout << ','; ring_json(ring); }
    std::cout << ']';
  }
  std::cout << "]}";
}
int main(int argc, char** argv) {
  try {
    if (argc != 3) throw std::runtime_error("usage: native MODE STREAM_PATH < binary-mask.txt");
    const std::string mode = argv[1];
    int width, height, stripe_height;
    if (!(std::cin >> width >> height >> stripe_height) || width < 1 || height < 1 || stripe_height < 2)
      throw std::runtime_error("invalid mask dimensions or stripe height (<2)");
    // Input fixture residency is not claimed as out-of-core memory performance.
    std::vector<unsigned char> mask(width * height);
    for (auto& value : mask) {
      int pixel;
      if (!(std::cin >> pixel) || (pixel != 0 && pixel != 1)) throw std::runtime_error("invalid mask");
      value = pixel;
    }
    RGBMatcher matcher(0xffffffffu);
    const Options options = {{"bounds", true}, {"versus", Identifier{"a"}}};
    auto bitmap_for = [&](int first_row, int end_row) {
      auto bitmap = std::make_unique<RawBitmap>(width, end_row - first_row);
      for (int y = first_row; y < end_row; ++y)
        for (int x = 0; x < width; ++x) {
          auto v = static_cast<unsigned char>(mask[y * width + x] ? 255 : 0);
          bitmap->draw_pixel(x, y - first_row, v, v, v, 255);
        }
      return bitmap;
    };
    std::cout << std::setprecision(17);
    const auto started = Clock::now();
    if (mode == "full") {
      auto bitmap = bitmap_for(0, height);
      PolygonFinder finder(bitmap.get(), &matcher, nullptr, options);
      std::unique_ptr<ProcessResult> result(finder.process_info());
      const double elapsed = milliseconds(started);
      std::cout << "{\"elapsed_ms\":" << elapsed << ",\"result\":";
      result_json(*result);
      std::cout << "}\n";
    } else if (mode == "retained" || mode == "streaming") {
      std::ofstream stream(argv[2]);
      if (!stream) throw std::runtime_error("cannot open stream path");
      std::unique_ptr<VerticalMerger> merger;
      GeoJsonStreamingMerger* streaming = nullptr;
      if (mode == "streaming") {
        auto concrete = std::make_unique<GeoJsonStreamingMerger>(1, Options{}, &stream);
        streaming = concrete.get();
        merger = std::move(concrete);
      } else merger = std::make_unique<VerticalMerger>(1, Options{});
      std::cout << "{\"steps\":[";
      int index = 0;
      for (int first = 0; first < height;) {
        const auto step_started = Clock::now();
        int end = std::min(first + stripe_height, height);
        auto bitmap = bitmap_for(first, end);
        PolygonFinder finder(bitmap.get(), &matcher, nullptr, options);
        std::unique_ptr<ProcessResult> tile(finder.process_info());
        // The merger requires raster scan order even for native trace results.
        // This native helper sorts polygon objects only, never their coordinates.
        tile->sort_polygons();
        int tile_groups = tile->groups;
        if (streaming) streaming->add_tile(*tile, end == height);
        else merger->add_tile(*tile);
        if (index++) std::cout << ',';
        std::cout << "{\"first_row\":" << first << ",\"end_row_exclusive\":" << end
                  << ",\"tile_groups_before_add\":" << tile_groups
                  << ",\"elapsed_ms\":" << milliseconds(step_started)
                  << ",\"emitted_bytes\":" << stream.tellp() << '}';
        if (end == height) break;
        first = end - 1; // Required identical one-scanline overlap; no resampling.
      }
      std::unique_ptr<ProcessResult> result(merger->process_info());
      const double elapsed = milliseconds(started);
      stream.close();
      std::cout << "],\"elapsed_ms\":" << elapsed << ",\"result\":";
      result_json(*result);
      std::cout << "}\n";
    } else throw std::runtime_error("unknown mode");
    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 2;
  }
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
