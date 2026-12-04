package com.checknetwork.app;

import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import org.json.JSONArray;
import org.json.JSONObject;

/** Synthetic report bytes always enter via the closed production parser. No probe traffic. */
final class TopologyComparisonFixtures {
    private TopologyComparisonFixtures() {}
    static String mixedRaw() throws Exception {
        return raw(2,new String[][]{
            {"local","192.0.2.1","192.0.2.2","192.0.2.9","192.0.2.1"},
            {"local","192.0.2.1","192.0.2.3","192.0.2.9","192.0.2.1"},
            {"local","192.0.2.1","?","?","192.0.2.9"},
            {}},new String[]{"","","timeout","timeout"});
    }
    static Report mixed() throws Exception {return ReportParser.parse(mixedRaw());}
    static String raw(int attempts,String[][] paths,String[] errors) throws Exception {
        JSONArray results=new JSONArray();int targets=paths.length/attempts,passed=0,degradedResults=0;
        for(int target=0;target<targets;target++){
            JSONArray records=new JSONArray();int failed=0;boolean degraded=false;
            for(int attempt=0;attempt<attempts;attempt++){
                int r=target*attempts+attempt;boolean partial=!errors[r].isEmpty();if(partial)failed++;
                boolean gaps=java.util.Arrays.asList(paths[r]).contains("?");degraded|=gaps&&!partial;
                JSONArray nodes=new JSONArray(),links=new JSONArray();
                for(int hop=0;hop<paths[r].length;hop++){
                    boolean unknown=paths[r][hop].equals("?");String status=unknown?"unknown":"healthy";
                    JSONObject node=new JSONObject().put("id","r"+r+"h"+hop).put("hop",hop).put("status",status);
                    if(!unknown){node.put("address",paths[r][hop]);if(hop>0)node.put("latency_ms",10+r*50+hop);}
                    nodes.put(node);
                    if(hop>0)links.put(new JSONObject().put("from","r"+r+"h"+(hop-1)).put("to","r"+r+"h"+hop).put("status",status));
                }
                JSONObject record=new JSONObject().put("attempt",attempt+1).put("status",partial?"unreachable":gaps?"degraded":"healthy")
                    .put("topology",new JSONObject().put("reached",!partial).put("nodes",nodes).put("links",links));
                if(partial)record.put("error_code",errors[r]).put("message","fixture interrupted; raw reason retained");
                records.put(record);
            }
            if(failed==0&&!degraded)passed++;if(degraded)degradedResults++;
            JSONObject details=new JSONObject().put("attempts",records).put("attempts_total",attempts).put("attempts_reached",attempts-failed)
                .put("attempts_failed",failed).put("attempts_unreached",0).put("attempts_execution_failed",failed).put("attempts_timed_out",failed).put("attempts_cancelled",0);
            results.put(new JSONObject().put("kind","traceroute").put("address","comparison-"+target+".example").put("status",failed==0?(degraded?"degraded":"healthy"):"unreachable")
                .put("started_at","2026-09-02T00:00:00Z").put("latency_ms",1).put("error_code",failed>0?"timeout":null).put("details",details));
        }
        return new JSONObject().put("id","comparison-fixture").put("status",passed==targets?"healthy":passed>0||degradedResults>0?"degraded":"unreachable").put("started_at","2026-09-02T00:00:00Z").put("duration_ms",1)
            .put("summary",new JSONObject().put("total",targets).put("passed",passed).put("failed",targets-passed)).put("results",results).toString();
    }
}
