import { EcommerceWorkspaceView } from '@/components/ecommerce/EcommerceWorkspaceView';
import { useEcommerceWorkspace } from '@/hooks/useEcommerceWorkspace';
export default function EcommerceOverviewPage() {
 const data=useEcommerceWorkspace('overview');
 return <EcommerceWorkspaceView kind="overview" data={data}/>;
}
