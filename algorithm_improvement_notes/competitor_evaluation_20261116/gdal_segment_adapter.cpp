// Evaluation adapter around the UNMODIFIED GDAL v3.8.4 SegmentMerger header.
// No scanline release: caller supplies disjoint supported-cell segments in tile order.
// Polygon mode emits closed rings; this does not add scalar selection or ring repair.
#include <algorithm>
#include <vector>
#include <memory>
#include <iomanip>
#include <chrono>
#include "cpl_error.h"
#include "segment_merger.h"
using namespace marching_squares;
using Clock = std::chrono::steady_clock;
struct Levels { double value=0; double level(int) const { return value; } };
struct Writer {
    std::vector<LineString> rings;
    size_t open=0;
    void addLine(double, LineString &ls, bool closed) {
        if (closed) rings.push_back(ls); else ++open;
    }
};
int main() {
    std::cout << std::setprecision(17);
    Writer writer; Levels levels;
    using Merger = SegmentMerger<Writer,Levels>;
    std::unique_ptr<Merger> merger;
    std::string command;
    while (std::cin >> command) {
        if (command == "NEW") {
            merger.reset(); writer=Writer(); std::cin >> levels.value;
            merger=std::make_unique<Merger>(writer,levels,true);
        } else if (command == "STEP") {
            int id,n; std::cin >> id >> n;
            std::vector<std::pair<Point,Point>> edges;
            for (int i=0;i<n;i++) {
                double a,b,c,d; std::cin >> a >> b >> c >> d;
                edges.push_back({Point(a,b),Point(c,d)});
            }
            const auto start=Clock::now();
            for (const auto &e:edges) merger->addSegment(0,e.first,e.second);
            const double elapsed=std::chrono::duration<double,std::milli>(Clock::now()-start).count();
            std::cout << "{\"step\":" << id << ",\"assemblyMs\":" << elapsed << ",\"rings\":[";
            for (size_t i=0;i<writer.rings.size();i++) {
                if(i)std::cout << ','; std::cout << '[';
                bool first=true;
                for (const auto &p:writer.rings[i]) {
                    if(!first)std::cout << ','; first=false;
                    std::cout << '[' << p.x << ',' << p.y << ']';
                }
                std::cout << ']';
            }
            std::cout << "]}" << std::endl;
        } else if (command == "END") {
            merger.reset();
            std::cout << "{\"finalOpenFragments\":" << writer.open << "}" << std::endl;
        } else return 2;
    }
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
