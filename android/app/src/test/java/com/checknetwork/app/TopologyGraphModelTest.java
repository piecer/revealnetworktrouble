package com.checknetwork.app;

import static org.junit.Assert.*;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Producer fixture replay, not a fresh network measurement. */
@RunWith(RobolectricTestRunner.class)
public class TopologyGraphModelTest {
    static Report fixture(String name) throws Exception {
        return ReportParser.parse(Files.readString(Path.of("../../testdata", name)));
    }
    @Test public void fullAttemptInventoryDoesNotDoubleCountRepresentativeTopology() throws Exception {
        var model=AnalysisPresentation.from(fixture("trace-observation-healthy-varied-paths-full.json")).topologyGraph();
        assertEquals("Two attempts, not the representative third topology",2,model.routes().size());
    }
    @Test public void foldedAndHiddenUnknownSpansPreserveResponsiveTailInProducerFixture() throws Exception {
        var model=AnalysisPresentation.from(fixture("compact-route-visual-report.json")).topologyGraph();
        var folded=model.project(4,false);
        assertEquals(6,folded.nodes().size());
        assertEquals("9.9.9.9",folded.nodes().get(5).address());
        assertEquals(2,folded.nodes().get(4).span());
        assertNull(folded.nodes().get(4).rttMs());
        var hidden=model.project(4,true);
        assertEquals(5,hidden.nodes().size());
        assertEquals("9.9.9.9",hidden.nodes().get(4).address());
        var bridge=hidden.edges().get(3);
        assertTrue(bridge.inferred());assertEquals(2,bridge.omittedHops());
        assertEquals(hidden.nodes().get(3).id(),bridge.from());
        assertEquals(hidden.nodes().get(4).id(),bridge.to());
        assertEquals(7,model.routes().get(4).nodes().size()); // facts untouched
    }
    /** Synthetic parser-valid fixture; never used as native execution acceptance. */
    static Report synthetic(int targets,int attempts,String[] addresses,String executionError) throws Exception {
        org.json.JSONArray results=new org.json.JSONArray();
        boolean unknown=java.util.Arrays.asList(addresses).contains("?");
        String status=!executionError.isEmpty()?"unreachable":unknown?"degraded":"healthy";
        for(int r=0;r<targets;r++) {
            org.json.JSONArray records=new org.json.JSONArray();
            for(int a=1;a<=attempts;a++) {
                org.json.JSONArray nodes=new org.json.JSONArray(),links=new org.json.JSONArray();
                for(int h=0;h<addresses.length;h++) {
                    boolean missing=addresses[h].equals("?");
                    var node=new org.json.JSONObject().put("id","hop-"+h).put("hop",h).put("status",missing?"unknown":"healthy");
                    if(!missing){node.put("address",addresses[h]);if(h>0)node.put("latency_ms",h*2.5);}
                    nodes.put(node);if(h>0)links.put(new org.json.JSONObject().put("from","hop-"+(h-1)).put("to","hop-"+h).put("status",missing?"unknown":"healthy"));
                }
                var record=new org.json.JSONObject().put("attempt",a).put("status",status).put("topology",new org.json.JSONObject().put("reached",executionError.isEmpty()).put("nodes",nodes).put("links",links));
                if(!executionError.isEmpty())record.put("error_code",executionError).put("message","Synthetic deadline interruption");
                records.put(record);
            }
            var details=new org.json.JSONObject().put("attempts",records).put("attempts_total",attempts).put("attempts_reached",executionError.isEmpty()?attempts:0).put("attempts_failed",executionError.isEmpty()?0:attempts).put("attempts_unreached",0).put("attempts_execution_failed",executionError.isEmpty()?0:attempts).put("attempts_timed_out",executionError.equals("timeout")?attempts:0).put("attempts_cancelled",executionError.equals("cancelled")?attempts:0);
            var result=new org.json.JSONObject().put("kind","traceroute").put("address","fixture-"+r+".example").put("status",status).put("started_at","2026-09-02T00:00:00Z").put("latency_ms",1).put("details",details);
            if(!executionError.isEmpty())result.put("error_code",executionError);
            results.put(result);
        }
        return ReportParser.parse(new org.json.JSONObject().put("id","synthetic-graph-fixture").put("status",status).put("started_at","2026-09-02T00:00:00Z").put("duration_ms",1).put("summary",new org.json.JSONObject().put("total",targets).put("passed",status.equals("healthy")?targets:0).put("failed",status.equals("healthy")?0:targets)).put("results",results).toString());
    }
    @Test public void interruptedObservedPrefixIsSelectableButNeverInCompletedCombinedGraph() throws Exception {
        var model=AnalysisPresentation.from(synthetic(1,1,new String[]{"local","192.0.2.1","?","?","192.0.2.8"},"timeout")).topologyGraph();
        assertEquals(com.checknetwork.app.core.TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL,model.routes().get(0).eligibility());
        assertFalse(model.routes().get(0).reached());assertFalse(model.routes().get(0).complete());
        assertTrue(model.project(-1,false).nodes().isEmpty());
        var partial=model.project(0,true);assertEquals(3,partial.nodes().size());assertTrue(partial.truncated());
        assertEquals("192.0.2.8",partial.nodes().get(2).address());assertTrue(partial.edges().get(1).inferred());
    }
    @Test public void sameAddressAtDifferentTtlIsNotCollapsedAndMissingLatencyNotInvented() throws Exception {
        var model=AnalysisPresentation.from(synthetic(1,1,new String[]{"local","192.0.2.1","?","192.0.2.1"},"")).topologyGraph();
        var graph=model.project(0,true);assertEquals(3,graph.nodes().size());
        assertNotEquals(graph.nodes().get(1).id(),graph.nodes().get(2).id());
        assertEquals(1,graph.nodes().get(1).ttlMin());assertEquals(3,graph.nodes().get(2).ttlMin());
        assertTrue(graph.edges().get(1).inferred());assertNull(graph.nodes().get(0).rttMs());
    }
    @Test public void leadingTrailingAndAllUnknownRunsNeverInventEndpoints() throws Exception {
        for(String[] addresses:new String[][]{{"?","?","192.0.2.1","?","?"},{"?","?","?"}}) {
            var model=AnalysisPresentation.from(synthetic(1,1,addresses,"")).topologyGraph();
            assertTrue(model.project(0,true).edges().isEmpty());
            assertEquals(addresses.length==3?0:1,model.project(0,true).nodes().size());
        }
    }
    @Test public void maximumCatalogUsesFairWholePrefixesAndEveryAttemptRemainsSelectable() throws Exception {
        String[] hops=new String[31];hops[0]="local";for(int i=1;i<hops.length;i++)hops[i]="192.0.2."+i;
        var model=AnalysisPresentation.from(synthetic(20,10,hops,"")).topologyGraph();
        assertEquals(200,model.routes().size());var graph=model.project(-1,false);
        assertEquals(500,graph.nodes().size());assertEquals(300,graph.edges().size());assertTrue(graph.truncated());assertEquals(6200,graph.totalNodes());
        java.util.Map<Integer,java.util.List<Integer>> positions=new java.util.HashMap<>();
        for(var n:graph.nodes())positions.computeIfAbsent(n.route(),ignored->new java.util.ArrayList<>()).add(n.position());
        assertEquals(200,positions.size());
        for(var list:positions.values()){assertTrue(list.size()>=2&&list.size()<=3);for(int i=0;i<list.size();i++)assertEquals(i,(int)list.get(i));}
        for(var route:model.routes())assertEquals(31,model.project(route.index(),false).nodes().size());
        assertEquals(graph,model.project(-1,false));
    }
    @Test public void producerFullAndCompactFailureWitnessCatalogsRetainMissingAttempts() throws Exception {
        for(String name:new String[]{"traceroute-timeout-full-report.json","traceroute-timeout-compact-report.json","traceroute-command-failure-full-report.json","traceroute-command-failure-compact-report.json","traceroute-failed-reached-parse-full-report.json","traceroute-failed-reached-parse-compact-report.json"}){
            var report=fixture(name);var model=AnalysisPresentation.from(report).topologyGraph();assertEquals(name,((Number)report.results().get(0).details().get("attempts_total")).intValue(),model.routes().size());
            assertTrue(model.routes().stream().anyMatch(r->r.eligibility()!=com.checknetwork.app.core.TopologyGraphModel.Eligibility.COMPLETED));
        }
    }
    @Test public void bothPresentationModesCarryTypedGraphFromExactProducerFixture() throws Exception {
        Report report=fixture("compact-route-visual-report.json");
        for(boolean local:new boolean[]{false,true}) {
            Object model;
            try { model=AnalysisPresentation.class.getMethod("topologyGraph").invoke(AnalysisPresentation.from(report,local)); }
            catch(NoSuchMethodException absent) { fail("Presentation must carry a typed topology graph, not counts-only text"); return; }
            assertEquals("com.checknetwork.app.core.TopologyGraphModel",model.getClass().getName());
            assertEquals(6, ((java.util.List<?>)model.getClass().getMethod("routes").invoke(model)).size());
        }
    }
}
