package com.checknetwork.app.core;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Immutable, occurrence-scoped view data; neither aliases nor inferred gaps enter report facts. */
public final class TopologyGraphModel {
    public static final int MAX_NODES=500, MAX_LINKS=1000;
    public enum Eligibility { COMPLETED, DIAGNOSTIC_PARTIAL, NO_OBSERVATIONS }
    public record Node(String id, int route, int position, int ttlMin, int ttlMax,
                       String address, Double rttMs, boolean aggregateRtt, boolean unknown, int span) {}
    public record Edge(String from, String to, int route, boolean inferred, int omittedHops) {}
    public record Route(int index, int resultIndex, int attempt, String target, Eligibility eligibility,
                        String error, String message, String resultError, String resultMessage, boolean reached, boolean complete,
                        List<Node> nodes, List<Edge> edges) {
        public Route { nodes=List.copyOf(nodes); edges=List.copyOf(edges); }
    }
    public record Projection(List<Node> nodes, List<Edge> edges, int totalNodes, int totalLinks,
                             boolean truncated) {
        public Projection { nodes=List.copyOf(nodes); edges=List.copyOf(edges); }
    }
    /** Display grouping only: occurrence IDs, edges and individual measurements stay intact. */
    public record SharedNode(String id, List<Node> observations) {
        public SharedNode { observations=List.copyOf(observations); }
    }
    public record Comparison(Projection occurrences, List<SharedNode> nodes, Map<String,String> displayIds) {
        public Comparison { nodes=List.copyOf(nodes); displayIds=Map.copyOf(displayIds); }
    }
    public Comparison compare(int selectedRoute,boolean hideUnknown,boolean includePartial) {
        Projection occurrences=project(selectedRoute,hideUnknown,includePartial);
        Map<String,List<Node>> groups=new java.util.LinkedHashMap<>();
        for(Node n:occurrences.nodes()) {
            // Never group symbolic source labels, unknowns, or ambiguous compact TTL ranges.
            String address=!n.unknown()&&n.ttlMin()==n.ttlMax()?numericAddress(n.address()):null;
            String key=address!=null?"ip:"+n.ttlMin()+":"+address:"occurrence:"+n.id();
            groups.computeIfAbsent(key,ignored->new ArrayList<>()).add(n);
        }
        List<SharedNode> nodes=new ArrayList<>();Map<String,String> ids=new HashMap<>();
        for(List<Node> group:groups.values()) {
            String id=group.get(0).id();nodes.add(new SharedNode(id,group));
            for(Node n:group)ids.put(n.id(),id);
        }
        return new Comparison(occurrences,nodes,ids);
    }
    private static String numericAddress(String address) {
        // A character whitelist cannot prevent resolver fallback for malformed IPv6.
        // Parse bytes only; topology accepts non-public literals without changing Geo policy.
        if(address.length()>45)return null;
        String literal=address.toLowerCase(java.util.Locale.ROOT);
        if(literal.indexOf(':')>=0&&literal.indexOf('.')>=0) {
            int tail=literal.lastIndexOf(':')+1;
            byte[] ipv4=GeoAddressPolicy.parse(literal.substring(tail));
            if(ipv4==null||ipv4.length!=4)return null;
            literal=literal.substring(0,tail)
                    +Integer.toHexString(((ipv4[0]&255)<<8)|(ipv4[1]&255))+":"
                    +Integer.toHexString(((ipv4[2]&255)<<8)|(ipv4[3]&255));
        }
        byte[] bytes=GeoAddressPolicy.parse(literal);
        if(bytes==null)return null;
        if(bytes.length==16) {
            boolean mapped=bytes[10]==(byte)255&&bytes[11]==(byte)255;
            for(int i=0;i<10;i++)if(bytes[i]!=0)mapped=false;
            if(mapped)bytes=java.util.Arrays.copyOfRange(bytes,12,16);
        }
        return java.util.Arrays.toString(bytes);
    }
    private final List<Route> routes;
    private final boolean sourceTruncated;
    private TopologyGraphModel(List<Route> routes,boolean truncated) { this.routes=List.copyOf(routes); sourceTruncated=truncated; }
    public List<Route> routes() { return routes; }
    public static TopologyGraphModel from(Report report) {
        List<Route> routes=new ArrayList<>();
        Map<String,Map<?,?>> compactRoutes=new HashMap<>();
        Map<String,Map<?,?>> compactNodes=new HashMap<>();
        report.compactTopology().ifPresent(compact -> {
            for(Object item:list(compact.opaqueData().get("nodes"))) { Map<?,?> n=map(item); compactNodes.put(text(n,"id"),n); }
            for(Object item:list(compact.opaqueData().get("routes"))) { Map<?,?> r=map(item); compactRoutes.put(integer(r,"result_index",0)+":"+integer(r,"attempt",1),r); }
        });
        for(int resultIndex=0;resultIndex<report.results().size();resultIndex++) {
            Report.Result result=report.results().get(resultIndex);
            if(result.kind()!=CheckKind.TRACEROUTE)continue;
            List<?> attempts=list(result.details().get("attempts"));
            int count=attempts.isEmpty()?Math.max(1,integer(result.details(),"attempts_total",1)):attempts.size();
            for(int c=1;c<=ContractLimits.MAX_TRACEROUTE_ATTEMPTS;c++)if(compactRoutes.containsKey(resultIndex+":"+c))count=Math.max(count,c);
            count=Math.min(ContractLimits.MAX_TRACEROUTE_ATTEMPTS,count);
            for(int a=0;a<count;a++) {
                Map<?,?> attempt=a<attempts.size()?map(attempts.get(a)):Map.of();
                int number=integer(attempt,"attempt",a+1), index=routes.size();
                String error=text(attempt,"error_code"),message=text(attempt,"message");
                // A result-wide failure is not assigned to an arbitrary completed attempt.
                if(attempts.isEmpty()&&compactRoutes.isEmpty()){error=result.errorCode();message=result.message();}
                Map<?,?> topology=map(attempt.get("topology"));
                if(attempts.isEmpty()&&count==1)topology=map(result.details().get("topology"));
                Map<?,?> compact=compactRoutes.getOrDefault(resultIndex+":"+number,Map.of());
                List<Node> nodes=new ArrayList<>();List<Edge> edges=new ArrayList<>();
                boolean complete=true,reached=false;
                if(!topology.isEmpty()) {
                    List<Map<?,?>> ordered=new ArrayList<>();for(Object item:list(topology.get("nodes")))ordered.add(map(item));
                    ordered.sort(Comparator.comparingInt(n->integer(n,"hop",0)));
                    Set<String> observedEdges=new HashSet<>();
                    for(Object item:list(topology.get("links"))) { Map<?,?> e=map(item);observedEdges.add(text(e,"from")+"\u0000"+text(e,"to")); }
                    String previous="";
                    for(Map<?,?> n:ordered) {
                        int pos=nodes.size();String id=index+":"+pos;
                        if(pos>0&&!observedEdges.contains(previous+"\u0000"+text(n,"id"))){complete=false;break;}
                        nodes.add(node(n,index,pos,id,false));
                        if(pos>0)edges.add(new Edge(index+":"+(pos-1),id,index,false,0));
                        previous=text(n,"id");
                    }
                    reached=Boolean.TRUE.equals(topology.get("reached"));
                } else if(!compact.isEmpty()) {
                    for(Object raw:list(compact.get("node_ids"))) {
                        int pos=nodes.size();String id=index+":"+pos;
                        nodes.add(node(compactNodes.getOrDefault(String.valueOf(raw),Map.of()),index,pos,id,true));
                        if(pos>0)edges.add(new Edge(index+":"+(pos-1),id,index,false,0));
                    }
                    complete=Boolean.TRUE.equals(compact.get("complete"));reached=Boolean.TRUE.equals(compact.get("reached"));
                }
                Eligibility eligibility=nodes.isEmpty()?Eligibility.NO_OBSERVATIONS:!error.isEmpty()?Eligibility.DIAGNOSTIC_PARTIAL:Eligibility.COMPLETED;
                if(!error.isEmpty()){complete=false;reached=false;}
                routes.add(new Route(index,resultIndex,number,clean(result.address()),eligibility,clean(error),clean(message),clean(result.errorCode()),clean(result.message()),reached,complete,nodes,edges));
            }
        }
        return new TopologyGraphModel(routes,report.compactTopology().map(Report.CompactTopology::truncated).orElse(false));
    }
    private static Node node(Map<?,?> n,int route,int position,String id,boolean compact) {
        boolean unknown="unknown".equals(text(n,"status"))||"unknown".equals(text(n,"kind"));
        Object latency=n.get(compact?"latency_ms_avg":"latency_ms");
        Double rtt=!unknown&&latency instanceof Number?((Number)latency).doubleValue():null;
        if(rtt!=null&&(!Double.isFinite(rtt)||rtt<0))rtt=null;
        int min=integer(n,compact?"hop_min":"hop",0),max=integer(n,compact?"hop_max":"hop",0);
        return new Node(id,route,position,min,max,clean(text(n,"address")),rtt,compact,unknown,1);
    }
    /** selectedRoute=-1 is completed attempts only; a selected interrupted attempt shows its observed prefix. */
    public Projection project(int selectedRoute,boolean hideUnknown) {
        return project(selectedRoute,hideUnknown,false);
    }
    private Projection project(int selectedRoute,boolean hideUnknown,boolean includePartial) {
        List<List<Node>> paths=new ArrayList<>();List<List<Edge>> connections=new ArrayList<>();
        boolean truncated=sourceTruncated;int totalNodes=0,totalLinks=0;
        for(Route route:routes) {
            if(selectedRoute>=0?route.index()!=selectedRoute:!includePartial&&route.eligibility()!=Eligibility.COMPLETED)continue;
            truncated|=!route.complete();
            List<Node> path=new ArrayList<>();List<Edge> links=new ArrayList<>();int skipped=0;
            for(int i=0;i<route.nodes().size();) {
                Node node=route.nodes().get(i++);
                if(node.unknown()) {
                    int end=i;while(end<route.nodes().size()&&route.nodes().get(end).unknown())end++;
                    int span=end-i+1;Node last=route.nodes().get(end-1);i=end;
                    if(hideUnknown){skipped+=span;continue;}
                    node=new Node(node.id(),node.route(),node.position(),node.ttlMin(),last.ttlMax(),"",null,false,true,span);
                }
                if(!path.isEmpty()) {
                    Node previous=path.get(path.size()-1);
                    links.add(new Edge(previous.id(),node.id(),route.index(),skipped>0||node.unknown()||previous.unknown(),skipped));
                }
                path.add(node);skipped=0;
            }
            paths.add(path);connections.add(links);totalNodes+=path.size();totalLinks+=links.size();
        }
        List<Node> nodes=new ArrayList<>();List<Edge> edges=new ArrayList<>();
        // Deterministic round-robin: node plus its incoming edge is one transaction.
        // Never resume beyond a refused transaction, even if another route is shorter.
        boolean[] stopped=new boolean[paths.size()];boolean progress=true;
        for(int position=0;progress;position++) {
            progress=false;
            for(int r=0;r<paths.size();r++) {
                if(stopped[r]||position>=paths.get(r).size())continue;
                if(nodes.size()>=MAX_NODES||(position>0&&edges.size()>=MAX_LINKS)){stopped[r]=true;truncated=true;continue;}
                nodes.add(paths.get(r).get(position));
                if(position>0)edges.add(connections.get(r).get(position-1));
                progress=true;
            }
        }
        return new Projection(nodes,edges,totalNodes,totalLinks,truncated);
    }
    private static Map<?,?> map(Object value) { return value instanceof Map<?,?> m?m:Map.of(); }
    private static List<?> list(Object value) { return value instanceof List<?> l?l:List.of(); }
    private static String text(Map<?,?> map,String key) { Object value=map.get(key);return value instanceof String?(String)value:""; }
    private static int integer(Map<?,?> map,String key,int fallback) { Object value=map.get(key);return value instanceof Number?((Number)value).intValue():fallback; }
    private static String clean(String value) { if(value==null)return "";String s=value.replaceAll("[\\p{Cc}\\p{Cf}]"," ");return s.substring(0,Math.min(512,s.length())); }
}
