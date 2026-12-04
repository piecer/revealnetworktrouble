package com.checknetwork.app;

import static org.junit.Assert.*;
import com.checknetwork.app.core.TopologyGraphModel;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Parser-valid fixture evidence, not physical-router identity or network acceptance. */
@RunWith(RobolectricTestRunner.class)
public class TopologyComparisonModelTest {
    @Test public void comparisonMaximumKeepsFairWholePrefixesAndBothEndpointIdentities() throws Exception {
        String[] hops=new String[31];hops[0]="local";for(int i=1;i<hops.length;i++)hops[i]="2001:db8:1234:5678:1234:5678:1234:"+Integer.toHexString(i);
        var model=TopologyGraphModel.from(TopologyGraphModelTest.synthetic(20,10,hops,"timeout"));var comparison=model.compare(-1,false,true);var p=comparison.occurrences();
        assertEquals(500,p.nodes().size());assertEquals(300,p.edges().size());assertEquals(6200,p.totalNodes());assertEquals(6000,p.totalLinks());assertTrue(p.truncated());
        var ids=p.nodes().stream().map(TopologyGraphModel.Node::id).collect(java.util.stream.Collectors.toSet());
        assertEquals(500,ids.size());assertEquals(ids,comparison.displayIds().keySet());
        for(var edge:p.edges()){assertTrue(ids.contains(edge.from()));assertTrue(ids.contains(edge.to()));assertNotEquals(comparison.displayIds().get(edge.from()),comparison.displayIds().get(edge.to()));}
        for(var route:model.routes()){
            var prefix=p.nodes().stream().filter(n->n.route()==route.index()).toList();assertTrue(prefix.size()>=2&&prefix.size()<=3);
            for(int i=0;i<prefix.size();i++)assertEquals(i,prefix.get(i).position());
            assertEquals(31,model.compare(route.index(),false,false).occurrences().nodes().size());
        }
        assertEquals(comparison,model.compare(-1,false,true));assertTrue(model.project(-1,false).nodes().isEmpty());
        assertThrows(UnsupportedOperationException.class,()->comparison.nodes().clear());
        assertThrows(UnsupportedOperationException.class,()->comparison.nodes().get(0).observations().clear());
    }
    @Test public void exactAndOneOverBudgetAccountForEveryOmittedOccurrence() throws Exception {
        for(int extra=0;extra<=1;extra++){
            String[][] paths=new String[20][];String[] errors=new String[20];java.util.Arrays.fill(errors,"");
            for(int r=0;r<20;r++){paths[r]=new String[25+(r==19?extra:0)];paths[r][0]="local";for(int h=1;h<paths[r].length;h++)paths[r][h]="192.0."+r+"."+h;}
            var model=TopologyGraphModel.from(com.checknetwork.app.core.ReportParser.parse(TopologyComparisonFixtures.raw(1,paths,errors)));
            var comparison=model.compare(-1,false,true);var p=comparison.occurrences();
            assertEquals(500,p.nodes().size());assertEquals(500+extra,p.totalNodes());assertEquals(480,p.edges().size());assertEquals(480+extra,p.totalLinks());assertEquals(extra==1,p.truncated());
            assertEquals(500,comparison.nodes().size());
        }
    }
    @Test public void sharedBranchRejoinAndCompactRangesRetainEachOriginalMeasurement() throws Exception {
        var model=TopologyGraphModel.from(TopologyComparisonFixtures.mixed());var c=model.compare(-1,false,true);var ids=c.displayIds();
        assertEquals(ids.get("0:1"),ids.get("1:1"));assertNotEquals(ids.get("0:2"),ids.get("1:2"));assertEquals(ids.get("0:3"),ids.get("1:3"));assertNotEquals(ids.get("0:1"),ids.get("0:4"));
        var group=c.nodes().stream().filter(n->n.id().equals(ids.get("0:1"))).findFirst().orElseThrow();
        assertEquals(List.of(11.0,61.0,111.0),group.observations().stream().map(TopologyGraphModel.Node::rttMs).toList());
        assertEquals(4,model.routes().size());assertEquals(TopologyGraphModel.Eligibility.NO_OBSERVATIONS,model.routes().get(3).eligibility());
        assertEquals(10,model.project(-1,false).nodes().size());
        var compact=TopologyGraphModel.from(TopologyGraphModelTest.fixture("compact-route-visual-report.json")).compare(-1,false,true);
        for(var shared:compact.nodes())for(var node:shared.observations())if(node.unknown()||node.ttlMin()!=node.ttlMax())assertEquals(1,shared.observations().size());
    }
    @Test public void canonicalNumericAddressGroupingNeverMergesUnknownOrAmbiguousLabels() throws Exception {
        String raw=TopologyComparisonFixtures.raw(1,new String[][]{
            {"local","2001:db8::1","::ffff:192.0.2.1","?","192.0.2.1","999.1.1.1"},
            {"local","2001:0DB8:0:0:0:0:0:1","192.0.2.1","?","192.0.2.1","999.1.1.1"}},new String[]{"",""});
        var report=com.checknetwork.app.core.ReportParser.parse(raw);var model=TopologyGraphModel.from(report);var comparison=model.compare(-1,false,true);var ids=comparison.displayIds();
        assertEquals("Equivalent numeric IPv6 must group without DNS",ids.get("0:1"),ids.get("1:1"));
        assertEquals(ids.get("0:2"),ids.get("1:2"));
        assertNotEquals(ids.get("0:2"),ids.get("0:4"));assertEquals(ids.get("0:4"),ids.get("1:4"));
        assertNotEquals(ids.get("0:3"),ids.get("1:3"));assertNotEquals(ids.get("0:0"),ids.get("1:0"));
        assertNotEquals("Malformed numeric-looking labels are not observed IP identity",ids.get("0:5"),ids.get("1:5"));
        assertEquals("2001:0DB8:0:0:0:0:0:1",model.routes().get(1).nodes().get(1).address());
    }
    @Test public void comparisonIncludesEveryInterruptedPrefixOnlyWhenExplicitlyEnabled() throws Exception {
        var report=TopologyGraphModelTest.synthetic(2,2,new String[]{"local","192.0.2.1","?","?","192.0.2.8"},"timeout");
        var before=report.results().toString();var model=TopologyGraphModel.from(report);
        var comparison=model.compare(-1,false,true);
        assertEquals("All four interrupted routes must contribute",16,comparison.occurrences().nodes().size());
        assertTrue(model.project(-1,false).nodes().isEmpty());
        assertTrue(model.compare(-1,false,false).occurrences().nodes().isEmpty());
        assertEquals(12,model.compare(-1,true,true).occurrences().nodes().size());
        assertEquals(4,model.compare(-1,true,true).occurrences().edges().stream().filter(e->e.inferred()&&e.omittedHops()==2).count());
        for(var route:model.routes()){assertFalse(route.complete());assertFalse(route.reached());assertEquals(TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL,route.eligibility());}
        assertEquals(before,report.results().toString());
    }
    @Test public void sameObservedAddressAtSameTtlSharesDisplayWithoutLosingOccurrences() throws Exception {
        var report=TopologyGraphModelTest.synthetic(2,2,new String[]{"local","192.0.2.1","192.0.2.2"},"");
        var model=TopologyGraphModel.from(report);
        Object comparison;
        try {comparison=model.getClass().getMethod("compare",int.class,boolean.class,boolean.class).invoke(model,-1,false,true);}
        catch(NoSuchMethodException missing){throw new AssertionError("Additive observed-hop comparison must exist; completed projection remains unchanged",missing);}
        var groups=(List<?>)comparison.getClass().getMethod("nodes").invoke(comparison);
        assertEquals("Only numeric observed addresses at an exact matching TTL are shared",6,groups.size());
        var occurrences=(TopologyGraphModel.Projection)comparison.getClass().getMethod("occurrences").invoke(comparison);
        assertEquals(12,occurrences.nodes().size());assertEquals(8,occurrences.edges().size());
        assertEquals(model.project(-1,false),occurrences);
        assertEquals(4,model.routes().size());
    }
}
